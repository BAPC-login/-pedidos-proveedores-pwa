import {
  HttpError,
  ROLES,
  assertMinimumRole,
  integer,
  monthKey,
  nowIso,
  number,
  optionalText,
  planFor,
  readJson,
  requireText,
  sanitizeFileName,
  sha256,
  uuid
} from '../core.js';
import {writeAudit} from '../auth.js';
import {linkExistingFile, recordSnapshot, storeFile} from '../storage.js';
import {Buffer} from 'node:buffer';
import {analyzeAuthorizedInvoice} from '../../../../worker/src/index.js';

const FILE_CHUNK_BYTES = 128 * 1024;
const FILE_BATCH_SIZE = 20;

function rows(result) {
  return result?.results || [];
}

function safeJson(value, fallback = null) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function locationAllowed(actor, locationId) {
  return actor.locationScope?.includes?.('*') || actor.locationScope?.includes?.(locationId);
}

async function incrementUsage(env, orgId, metric, amount = 1) {
  const key = monthKey();
  await env.DB.prepare(`
    INSERT INTO usage_counters (org_id, month_key, metric, quantity, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(org_id, month_key, metric)
    DO UPDATE SET quantity = quantity + excluded.quantity, updated_at = excluded.updated_at
  `).bind(orgId, key, metric, amount, nowIso()).run();
}

async function usageValue(env, orgId, metric) {
  const row = await env.DB.prepare('SELECT quantity FROM usage_counters WHERE org_id = ? AND month_key = ? AND metric = ?')
    .bind(orgId, monthKey(), metric).first();
  return Number(row?.quantity || 0);
}

export async function listInvoices(env, actor, url) {
  const supplierId = String(url.searchParams.get('supplierId') || '');
  const result = await env.DB.prepare(`
    SELECT i.*, s.name AS supplier_name,
      GROUP_CONCAT(DISTINCT il.location_id) AS location_ids,
      GROUP_CONCAT(DISTINCT l.name) AS location_names,
      f.storage_key AS pdf_key, f.file_name AS pdf_name
    FROM invoices i
    JOIN suppliers s ON s.id = i.supplier_id
    LEFT JOIN invoice_location_links il ON il.invoice_id = i.id
    LEFT JOIN locations l ON l.id = il.location_id
    LEFT JOIN files f ON f.id = i.pdf_file_id
    WHERE i.org_id = ? AND (? = '' OR i.supplier_id = ?)
    GROUP BY i.id
    ORDER BY i.invoice_date DESC, i.created_at DESC LIMIT 500
  `).bind(actor.orgId, supplierId, supplierId).all();
  return rows(result).filter(invoice => {
    const locations=String(invoice.location_ids||'').split(',').filter(Boolean);
    return actor.locationScope?.includes?.('*') || locations.some(id=>locationAllowed(actor,id));
  }).map(invoice => ({
    id: invoice.id,
    supplierId: invoice.supplier_id,
    supplierName: invoice.supplier_name,
    invoiceNumber: invoice.invoice_number,
    documentType: invoice.document_type,
    invoiceDate: invoice.invoice_date,
    netTotal: Number(invoice.net_total || 0),
    taxTotal: Number(invoice.tax_total || 0),
    grossTotal: Number(invoice.gross_total || 0),
    status: invoice.status,
    createdAt: invoice.created_at,
    pdfFileId: invoice.pdf_file_id || null,
    pdfKey: invoice.pdf_key || '',
    pdfName: invoice.pdf_name || '',
    locationIds: String(invoice.location_ids || '').split(',').filter(Boolean),
    locationNames: String(invoice.location_names || '').split(',').filter(Boolean)
  }));
}

export async function createInvoice(request, env, actor) {
  assertMinimumRole(actor.role, ROLES.RECEIVER);
  const body = await readJson(request);
  const supplierId = String(body.supplierId || '');
  const supplier = await env.DB.prepare('SELECT id, name FROM suppliers WHERE id = ? AND org_id = ? AND active = 1')
    .bind(supplierId, actor.orgId).first();
  if (!supplier) throw new HttpError(400, 'Proveedor inválido', 'invalid_supplier');
  const invoiceNumber = requireText(body.invoiceNumber, 'Número de factura', {max: 80});
  const documentType = optionalText(body.documentType || '33', {max: 10});
  const invoiceDate = requireText(body.invoiceDate, 'Fecha de factura', {max: 20});
  const duplicate = await env.DB.prepare(`
    SELECT id FROM invoices WHERE org_id = ? AND supplier_id = ? AND document_type = ? AND invoice_number = ?
  `).bind(actor.orgId, supplierId, documentType, invoiceNumber).first();
  if (duplicate) throw new HttpError(409, 'Esta factura ya fue registrada', 'duplicate_invoice');
  const sourceLines = Array.isArray(body.lines) ? body.lines : [];
  if (!sourceLines.length) throw new HttpError(400, 'La factura no contiene líneas', 'empty_invoice');
  if (sourceLines.length > 1000) throw new HttpError(400, 'La factura supera 1.000 líneas', 'too_many_items');
  const totals = body.totals || {};
  const orderIds = [...new Set((Array.isArray(body.orderIds) ? body.orderIds : []).map(String).filter(Boolean))];
  const locationIds = new Set();
  if (!orderIds.length) {
    const locationId=String(body.locationId||'');
    const location=await env.DB.prepare('SELECT id FROM locations WHERE id = ? AND org_id = ? AND active = 1').bind(locationId,actor.orgId).first();
    if (!location || !locationAllowed(actor,location.id)) throw new HttpError(400,'Selecciona un local válido','invalid_location');
    locationIds.add(location.id);
  }
  const invoiceId = uuid();
  const timestamp = nowIso();
  const statements = [env.DB.prepare(`
    INSERT INTO invoices
      (id, org_id, supplier_id, invoice_number, document_type, invoice_date, currency,
       net_total, tax_total, additional_tax_total, freight_total, gross_total, status,
       ai_model, ai_confidence, reviewed_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'review', ?, ?, ?, ?, ?)
  `).bind(
    invoiceId, actor.orgId, supplierId, invoiceNumber, documentType, invoiceDate,
    optionalText(body.currency || 'CLP', {max: 10}),
    integer(totals.net, {min: 0, max: 9999999999}),
    integer(totals.vat ?? totals.tax, {min: 0, max: 9999999999}),
    integer(totals.additionalTax, {min: 0, max: 9999999999}),
    integer(totals.freight, {min: 0, max: 9999999999}),
    integer(totals.total, {min: 0, max: 9999999999}),
    optionalText(body.aiModel, {max: 100}),
    number(body.aiConfidence, {min: 0, max: 1}), actor.userId, timestamp, timestamp
  )];
  for (const [index, raw] of sourceLines.entries()) {
    const lineId = uuid();
    const productId = raw.productId ? String(raw.productId) : null;
    if (productId) {
      const product = await env.DB.prepare('SELECT id FROM products WHERE id = ? AND org_id = ?').bind(productId, actor.orgId).first();
      if (!product) throw new HttpError(400, `Producto inválido en línea ${index + 1}`, 'invalid_product');
    }
    const totalUnits = number(raw.units ?? raw.totalUnits, {min: 0, max: 10000000});
    const grossLineTotal = integer(raw.grossLineTotal, {min: 0, max: 9999999999});
    const grossUnitPrice = integer(raw.grossUnitPrice || (totalUnits ? grossLineTotal / totalUnits : 0), {min: 0, max: 999999999});
    const reviewStatus = productId ? 'confirmed' : 'unmatched';
    statements.push(env.DB.prepare(`
      INSERT INTO invoice_lines
        (id, invoice_id, supplier_product_id, product_id, source_description, supplier_sku,
         package_quantity, units_per_package, total_units, net_line_total, tax_line_total,
         additional_tax_line_total, gross_line_total, gross_unit_price, match_confidence,
         match_method, review_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      lineId, invoiceId, raw.supplierProductId || null, productId,
      requireText(raw.sourceDescription || raw.sourceLine || raw.descriptionOriginal || raw.description, `Descripción línea ${index + 1}`, {max: 500}),
      optionalText(raw.supplierSku || raw.code, {max: 100}),
      number(raw.packageQty ?? raw.invoiceQuantity, {min: 0, max: 1000000}),
      number(raw.packSize, {min: 0.001, max: 100000, fallback: 1}), totalUnits,
      integer(raw.netLineTotal, {min: 0, max: 9999999999}),
      integer(raw.vatLine ?? raw.taxLineTotal, {min: 0, max: 9999999999}),
      integer(raw.additionalTaxLine ?? raw.additionalTaxLineTotal, {min: 0, max: 9999999999}),
      grossLineTotal, grossUnitPrice,
      number(raw.confidence ?? raw.matchConfidence, {min: 0, max: 1}),
      optionalText(raw.matchMethod || 'manual-review', {max: 80}), reviewStatus, timestamp, timestamp
    ));
    if (productId && grossUnitPrice > 0) {
      statements.push(env.DB.prepare(`
        INSERT INTO price_history (id, org_id, supplier_id, product_id, invoice_id, gross_unit_price, currency, observed_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(uuid(), actor.orgId, supplierId, productId, invoiceId, grossUnitPrice, optionalText(body.currency || 'CLP', {max: 10}), invoiceDate, timestamp));
      statements.push(env.DB.prepare(`
        UPDATE supplier_products SET last_gross_unit_price = ?, last_purchased_at = ?, updated_at = ?
        WHERE org_id = ? AND supplier_id = ? AND product_id = ?
      `).bind(grossUnitPrice, invoiceDate, timestamp, actor.orgId, supplierId, productId));
    }
  }
  for (const orderId of orderIds) {
    const order = await env.DB.prepare('SELECT id, location_id FROM orders WHERE id = ? AND org_id = ? AND supplier_id = ?')
      .bind(orderId, actor.orgId, supplierId).first();
    if (!order || !locationAllowed(actor,order.location_id)) throw new HttpError(400, 'Pedido relacionado inválido', 'invalid_order');
    locationIds.add(order.location_id);
    statements.push(env.DB.prepare(`
      INSERT INTO invoice_order_links (id, org_id, invoice_id, order_id, created_at) VALUES (?, ?, ?, ?, ?)
    `).bind(uuid(), actor.orgId, invoiceId, orderId, timestamp));
  }
  for (const locationId of locationIds) {
    statements.push(env.DB.prepare('INSERT OR IGNORE INTO invoice_location_links (invoice_id, org_id, location_id, created_at) VALUES (?, ?, ?, ?)').bind(invoiceId,actor.orgId,locationId,timestamp));
  }
  await env.DB.batch(statements);
  if (body.sourceFileId) {
    await env.DB.prepare('UPDATE invoices SET pdf_file_id = ?, updated_at = ? WHERE id = ? AND org_id = ?').bind(String(body.sourceFileId), nowIso(), invoiceId, actor.orgId).run();
    await linkExistingFile(env, actor, {fileId: String(body.sourceFileId), entityType: 'invoice', entityId: invoiceId, documentKind: 'invoice_original', revision: 1, metadata: {invoiceNumber}});
  }
  await recordSnapshot(env, actor, {entityType: 'invoice', entityId: invoiceId, locationId: [...locationIds][0] || null, revision: 1, snapshot: {...body, id: invoiceId, supplierName: supplier.name, locationIds:[...locationIds]}});
  await writeAudit(env, actor, request, 'invoice.create', 'invoice', invoiceId, {supplierId, invoiceNumber, lines: sourceLines.length, orderIds});
  return {id: invoiceId, supplierId, supplierName: supplier.name, invoiceNumber, invoiceDate, status: 'review', grossTotal: integer(totals.total, {min: 0}), lineCount: sourceLines.length};
}

export async function analyzeInvoice(request, env, actor) {
  assertMinimumRole(actor.role, ROLES.RECEIVER);
  const limits = planFor(actor.organization.plan);
  const used = await usageValue(env, actor.orgId, 'ai_documents');
  if (used >= limits.aiDocumentsPerMonth) throw new HttpError(402, 'Límite mensual de documentos con IA alcanzado', 'plan_limit');
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'Adjunta una factura', 'missing_file');
  if (file.size > 12 * 1024 * 1024) throw new HttpError(413, 'La factura supera 12 MB', 'file_too_large');
  const sourceFile = await storeFile(env, actor, file, {purpose: 'invoice-source'});
  await incrementUsage(env, actor.orgId, 'file_bytes', file.size);
  const upstream = new FormData();
  upstream.append('file', file, file.name || 'factura');
  const orderFile = form.get('orderFile');
  if (orderFile instanceof File) upstream.append('orderFile', orderFile, orderFile.name || 'pedido.pdf');
  let context = {};
  try { context = JSON.parse(String(form.get('context') || '{}')); } catch { throw new HttpError(400, 'Contexto inválido', 'invalid_context'); }
  if (!context || typeof context !== 'object' || Array.isArray(context))
    throw new HttpError(400, 'Contexto inválido', 'invalid_context');
  if ((context.organizationId !== undefined && context.organizationId !== actor.orgId) ||
      (context.orgId !== undefined && context.orgId !== actor.orgId))
    throw new HttpError(403, 'Organización no autorizada', 'forbidden');
  context.organizationId = actor.orgId;
  context.requestedBy = actor.userId;
  upstream.append('context', JSON.stringify(context));
  // The existing HTTP/RPC boundary resolved actor on the server. Do not forward
  // identity over public HTTP or mint a synthetic session.
  const internalRequest = new Request('https://internal.invalid/invoice-analysis', {
    method: 'POST', body: upstream
  });
  const response = await analyzeAuthorizedInvoice(internalRequest, env, actor);
  const payload = await response.json();
  if (!response.ok || !payload.ok)
    throw new HttpError(response.status, payload.error || 'La IA no pudo analizar la factura', payload.code || 'ai_failed');
  await incrementUsage(env, actor.orgId, 'ai_documents', 1);
  await writeAudit(env, actor, request, 'invoice.analyze', 'invoice', '', {model: payload.model, fileName: file.name});
  return {...payload, sourceFile};
}

function buildStorageKey(actor, purpose, fileName, backend) {
  return `${backend}/${actor.orgId}/${purpose}/${new Date().toISOString().slice(0, 10)}/${uuid()}-${sanitizeFileName(fileName)}`;
}

async function persistD1File(env, fileId, data, timestamp) {
  const bytes = new Uint8Array(data);
  const pending = [];
  for (let offset = 0, index = 0; offset < bytes.length; offset += FILE_CHUNK_BYTES, index++) {
    const chunk = Buffer.from(bytes.subarray(offset, Math.min(offset + FILE_CHUNK_BYTES, bytes.length))).toString('base64');
    pending.push(env.DB.prepare(`
      INSERT INTO file_chunks (file_id, chunk_index, data_base64, created_at) VALUES (?, ?, ?, ?)
    `).bind(fileId, index, chunk, timestamp));
    if (pending.length >= FILE_BATCH_SIZE) await env.DB.batch(pending.splice(0));
  }
  if (pending.length) await env.DB.batch(pending);
}

export async function uploadFile(request, env, actor, url) {
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'Adjunta un archivo', 'missing_file');
  if (file.size > 20 * 1024 * 1024) throw new HttpError(413, 'El archivo supera 20 MB', 'file_too_large');

  const limits = planFor(actor.organization.plan);
  const usedBytes = await usageValue(env, actor.orgId, 'file_bytes');
  if (usedBytes + file.size > limits.fileBytes) {
    throw new HttpError(402, 'Límite de almacenamiento del plan alcanzado', 'plan_limit');
  }

  const purpose = String(url.searchParams.get('purpose') || 'general').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'general';
  const data = await file.arrayBuffer();
  const hash = await sha256(data);
  const fileId = uuid();
  const contentType = file.type || 'application/octet-stream';
  const backend = env.FILES ? 'r2' : 'd1';
  const key = buildStorageKey(actor, purpose, file.name || 'archivo', backend);
  const timestamp = nowIso();

  if (env.FILES) {
    await env.FILES.put(key, data, {
      httpMetadata: {contentType},
      customMetadata: {orgId: actor.orgId, uploadedBy: actor.userId, sha256: hash}
    });
  }

  try {
    await env.DB.prepare(`
      INSERT INTO files (id, org_id, storage_key, file_name, content_type, size_bytes, sha256, purpose, uploaded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(fileId, actor.orgId, key, file.name || 'archivo', contentType, file.size, hash, purpose, actor.userId, timestamp).run();

    if (!env.FILES) await persistD1File(env, fileId, data, timestamp);
  } catch (error) {
    await env.DB.prepare('DELETE FROM files WHERE id = ?').bind(fileId).run().catch(() => {});
    if (env.FILES) await env.FILES.delete(key).catch(() => {});
    throw error;
  }

  await incrementUsage(env, actor.orgId, 'file_bytes', file.size);
  await writeAudit(env, actor, request, 'file.upload', 'file', fileId, {purpose, size: file.size, backend});
  return {id: fileId, key, name: file.name, size: file.size, contentType, backend};
}

export async function getFile(env, actor, key) {
  const record = await env.DB.prepare(`
    SELECT id, storage_key, file_name, content_type, size_bytes
    FROM files WHERE org_id = ? AND storage_key = ?
  `).bind(actor.orgId, key).first();
  if (!record) throw new HttpError(404, 'Archivo no encontrado', 'not_found');

  if (key.startsWith('d1/')) {
    const chunkResult = await env.DB.prepare(`
      SELECT data_base64 FROM file_chunks WHERE file_id = ? ORDER BY chunk_index
    `).bind(record.id).all();
    const chunks = rows(chunkResult).map(row => Buffer.from(String(row.data_base64 || ''), 'base64'));
    if (!chunks.length && Number(record.size_bytes || 0) > 0) {
      throw new HttpError(404, 'Contenido de archivo no encontrado', 'not_found');
    }
    const body = Buffer.concat(chunks);
    return new Response(body, {
      headers: {
        'Content-Type': record.content_type || 'application/octet-stream',
        'Content-Length': String(body.byteLength),
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(record.file_name || 'archivo')}`,
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }

  if (!env.FILES) throw new HttpError(404, 'Archivo no encontrado', 'not_found');
  const object = await env.FILES.get(key);
  if (!object) throw new HttpError(404, 'Archivo no encontrado', 'not_found');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('Cache-Control', 'private, max-age=60');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(object.body, {headers});
}

export async function auditLog(env, actor, url) {
  assertMinimumRole(actor.role, ROLES.ADMIN);
  const limit = Math.min(500, Math.max(1, integer(url.searchParams.get('limit'), {min: 1, max: 500, fallback: 100})));
  const group=String(url.searchParams.get('group')||''),offset=Math.min(100000,Math.max(0,Number.parseInt(url.searchParams.get('offset')||'0',10)||0));
  const production="(entity_type IN ('order','order_batch','order_file','reception','invoice','payment','payment_document','approval','purchase_context') OR action LIKE 'order.%' OR action LIKE 'reception.%' OR action LIKE 'invoice.%' OR action LIKE 'payment.%')";
  const predicate=group==='production'?production:group==='configuration'?'NOT '+production:'1=1';
  const result = await env.DB.prepare(`
    SELECT id, actor_user_id, actor_email, action, entity_type, entity_id, metadata_json, created_at
    FROM audit_logs WHERE org_id = ? AND ${predicate} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?
  `).bind(actor.orgId, limit,offset).all();
  return rows(result).map(row => ({
    id: row.id,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadata: safeJson(row.metadata_json, {}),
    createdAt: row.created_at
  }));
}
