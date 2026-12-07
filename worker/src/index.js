import {authenticate} from '../../professional/worker/src/auth.js';
import {enforceSessionIdlePolicy} from '../../professional/worker/src/session-policy-v87.js';
import {HttpError,ROLES,assertMinimumRole,monthKey,nowIso,planFor} from '../../professional/worker/src/core.js';

const DEFAULT_MODEL = 'gemini-3.5-flash';
const FALLBACK_MODELS = ['gemini-3.1-flash-lite', 'gemini-2.5-flash'];
const MAX_INVOICE_BYTES = 12 * 1024 * 1024;
const MAX_ORDER_BYTES = 3 * 1024 * 1024;
const MAX_COMBINED_BYTES = 16 * 1024 * 1024;
const GEMINI_TIMEOUT_MS = 72000;
const MAX_CONTEXT_BYTES = 64 * 1024;
const LEGACY_AI_ATTEMPT_METRIC = 'ai_legacy_provider_attempts';

const STOP_WORDS = new Set([
  'DE','DEL','LA','LAS','EL','LOS','Y','CON','SIN','UN','UNA','UND','UNID','UNIDAD','UNIDADES',
  'CAJA','CAJAS','BOT','BOTELLA','BOTELLAS','BEB','BEBIDA','BEBIDAS','PROD','PRODUCTO','PACK',
  'FORMATO','VID','VIDRIO','VNR','PET','DISPLAY','RETORNABLE','RET','TR','TAPA','ROSCA',
  'LICOR','PISCO','WHIS','WHISKY','GIN','TEQUILA','VODKA','RON','CERVEZA','BEBESTIBLE'
]);

const CHARGE_WORDS = [
  'FLETE','FLETES','DESPACHO','TRANSPORTE','MERCADERIAS','RECARGO','SUBTOTAL','TOTAL','NETO',
  'IVA','I V A','IABA','I B A','IMPUESTO','ADICIONAL','DESCUENTO','DEPOSITO','GARANTIA','CUOTA'
];

const corsHeaders = origin => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Pedidos-Client',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin'
});

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || 'https://bapc-login.github.io,http://localhost:8788,http://127.0.0.1:8788')
    .split(',').map(value => value.trim()).filter(Boolean);
  if (!origin) return allowed[0] || '*';
  return allowed.some(value => origin === value || origin.startsWith(`${value}:`)) ? origin : '';
}

function json(payload, status = 200, origin = '*') {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(origin)}
  });
}

function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let text = String(value ?? '').trim().replace(/\s/g, '').replace(/\$/g, '');
  if (!text) return 0;
  if (text.includes(',') && text.includes('.')) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(/,/g, '');
  } else if (text.includes(',')) text = text.replace(',', '.');
  else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalize(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/×/g, 'X').replace(/[^A-Z0-9.,%°X]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function expandAbbreviations(value) {
  return normalize(value)
    .replace(/\bS\s*[/.-]?\s*AZ(?:UCAR)?\b/g, ' SIN AZUCAR ')
    .replace(/\bZERO\b|\bLIGHT\b|\bSUGAR FREE\b/g, ' SIN AZUCAR ')
    .replace(/\bESP(?:EC)?\.?\b/g, ' ESPECIAL ')
    .replace(/\bTRANSP(?:ARENTE)?\.?\b|\bTRANS\.?\b/g, ' TRANSPARENTE ')
    .replace(/\bNOB\.?\b/g, ' NOBEL ')
    .replace(/\bJW\b|\bJOHNNIE\b/g, ' JOHNNIE WALKER ')
    .replace(/\bCOCA\s+COLA\s+SIN\s+AZUCAR\b/g, ' COCA COLA ZERO ')
    .replace(/\s+/g, ' ').trim();
}

function contentMl(value) {
  const text = expandAbbreviations(value);
  const matches = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(ML|CC|LTS?|LT|LITROS?)/g)];
  if (matches.length) {
    const match = matches[matches.length - 1];
    const amount = Number(match[1].replace(',', '.')) || 0;
    if (/^(L|LT|LTS|LITRO)/.test(match[2])) {
      if (amount >= 20 && amount <= 60 && /\bLITRO\b/.test(text)) return 1000;
      return Math.round(amount * 1000);
    }
    return Math.round(amount);
  }
  if (/\b1[.,]5\b/.test(text)) return 1500;
  if (/\bLITRO\b|\b1L\b/.test(text)) return 1000;
  const standalone = text.match(/(?:^|\s)(250|330|350|500|600|700|750|900|1000|1500|2000)(?=\s|$)/);
  return standalone ? Number(standalone[1]) : 0;
}

function alcoholDegree(value) {
  const text = expandAbbreviations(value)
    .replace(/\d+(?:[.,]\d+)?\s*(?:ML|CC|LTS?|LT|LITROS?)/g, ' ')
    .replace(/(?:^|\s)\d{1,3}\s*X\s*\d{2,4}(?=\s*(?:ML|CC))/g, ' ')
    .replace(/(?:ML|CC)\s*X\s*0?\d{1,3}/g, ' ');
  const explicit = text.match(/(?:^|\s)(\d{2}(?:[.,]\d)?)\s*(?:GL|GRADOS?|°)(?=\s|$)/);
  if (explicit) return Number(explicit[1].replace(',', '.')) || 0;
  const values = [...text.matchAll(/(?:^|\s)(\d{2}(?:[.,]\d)?)(?=\s|$)/g)]
    .map(match => Number(match[1].replace(',', '.')))
    .filter(number => number >= 15 && number <= 60);
  return values[0] || 0;
}

function isOnePointFive(value) {
  const ml = contentMl(value);
  return ml >= 1450 && ml <= 1550;
}

function orderPackSize(unit, description = '') {
  const label = normalize(unit);
  const parenthesized = String(unit || '').match(/\((\d+)\)/);
  if (parenthesized) return Math.max(1, Number(parenthesized[1]) || 1);
  if (label.includes('DISPLAY')) return isOnePointFive(description) ? 6 : 24;
  return 1;
}

function explicitPackFromDescription(value) {
  const text = expandAbbreviations(value);
  let match = text.match(/(?:^|\s)(\d{1,3})\s*X\s*\d{2,4}\s*(?:ML|CC)\b/);
  if (match) return Math.max(1, Number(match[1]) || 1);
  match = text.match(/(?:ML|CC)\s*X\s*0?(\d{1,3})\b/);
  if (match) return Math.max(1, Number(match[1]) || 1);
  match = text.match(/(?:^|\s)X\s*0?(\d{1,3})(?=\s|$)/);
  if (match) return Math.max(1, Number(match[1]) || 1);
  match = text.match(/(?:DISPLAY|CAJA|PACK)\s*(?:DE\s*)?(\d{1,3})\b/);
  return match ? Math.max(1, Number(match[1]) || 1) : 0;
}

function parseQuantityCell(raw, fallback = 0) {
  const text = String(raw || '').trim();
  if (!text) return Math.max(0, numeric(fallback));
  const normalized = text.replace(',', '.');
  const fractionLike = normalized.match(/^\s*(\d+(?:\.\d+)?)\s*[/\-]\s*0+(?:\.0+)?\s*$/);
  if (fractionLike) return Math.max(0, Number(fractionLike[1]) || 0);
  const first = normalized.match(/\d+(?:\.\d+)?/);
  return first ? Math.max(0, Number(first[0]) || 0) : Math.max(0, numeric(fallback));
}

function isChargeLine(value) {
  const text = expandAbbreviations(value);
  if (!text) return false;
  const productSignals = ['COCA','FANTA','MISTRAL','RAMAZZOTTI','OLMECA','KAHLUA','TANQUERAY','WALKER','CARMEN'];
  if (productSignals.some(word => text.includes(word))) return false;
  return CHARGE_WORDS.some(word => text === word || text.startsWith(`${word} `) || text.includes(` ${word} `));
}

function stripped(value) {
  return expandAbbreviations(value)
    .replace(/\d+(?:[.,]\d+)?\s*(?:ML|CC|LTS?|LT|LITROS?)/g, ' ')
    .replace(/(?:^|\s)\d{1,3}\s*X\s*\d{2,4}(?=\s*(?:ML|CC))/g, ' ')
    .replace(/(?:ML|CC)\s*X\s*0?\d{1,3}/g, ' ')
    .replace(/(?:^|\s)X\s*0?\d{1,3}(?=\s|$)/g, ' ')
    .replace(/\b\d{2}(?:[.,]\d)?\s*(?:GL|GRADOS?|°)?\b/g, ' ')
    .replace(/\b(?:VNR|VID|VIDRIO|PET|RETORNABLE|RET|TR|BOT|BOTELLA|BOTELLAS|CAJA|CAJAS|PACK|DISPLAY)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function tokens(value) {
  return stripped(value).split(' ').filter(token => token.length > 1 && !STOP_WORDS.has(token) && !/^\d+$/.test(token));
}

function tokenSimilarity(left, right) {
  if (left === right) return 1;
  if (left.length >= 3 && right.length >= 3 && (left.startsWith(right) || right.startsWith(left))) {
    return Math.min(left.length, right.length) / Math.max(left.length, right.length) * .92 + .08;
  }
  const a = new Set(left), b = new Set(right);
  let overlap = 0;
  for (const char of a) if (b.has(char)) overlap++;
  return overlap / Math.max(a.size, b.size, 1) * .55;
}

function trigramSet(value) {
  const compact = stripped(value).replace(/\s/g, '');
  const set = new Set();
  if (compact.length < 3) { if (compact) set.add(compact); return set; }
  for (let index = 0; index <= compact.length - 3; index++) set.add(compact.slice(index, index + 3));
  return set;
}

function trigramSimilarity(left, right) {
  const a = trigramSet(left), b = trigramSet(right);
  if (!a.size || !b.size) return 0;
  let hits = 0;
  for (const gram of a) if (b.has(gram)) hits++;
  return hits / new Set([...a, ...b]).size;
}

function variantFlags(value) {
  const text = expandAbbreviations(value);
  return {
    zero: /\bZERO\b|\bSIN AZUCAR\b/.test(text),
    normal: /\bNORMAL\b|\bORIGINAL\b/.test(text),
    transparent: /\bTRANSPARENTE\b/.test(text),
    special: /\bESPECIAL\b/.test(text),
    nobel: /\bNOBEL\b/.test(text),
    silver: /\bSILVER\b/.test(text),
    black: /\bBLACK\b/.test(text),
    red: /\bRED\b/.test(text)
  };
}

function variantAdjustment(source, product) {
  const a = variantFlags(source), b = variantFlags(product);
  let score = 0;
  const exclusive = [['zero','normal'],['black','red']];
  for (const [left, right] of exclusive) {
    if ((a[left] && b[right]) || (a[right] && b[left])) score -= .48;
  }
  for (const key of ['zero','normal','transparent','special','nobel','silver','black','red']) {
    if (a[key] && b[key]) score += .08;
  }
  return score;
}

function textSimilarity(source, product) {
  const sourceTokens = tokens(source), productTokens = tokens(product);
  if (!sourceTokens.length || !productTokens.length) return 0;
  let productCoverage = 0;
  for (const productToken of productTokens) productCoverage += Math.max(0, ...sourceTokens.map(sourceToken => tokenSimilarity(sourceToken, productToken)));
  productCoverage /= productTokens.length;
  let sourceCoverage = 0;
  for (const sourceToken of sourceTokens) sourceCoverage += Math.max(0, ...productTokens.map(productToken => tokenSimilarity(sourceToken, productToken)));
  sourceCoverage /= sourceTokens.length;
  return Math.min(1, productCoverage * .56 + sourceCoverage * .24 + trigramSimilarity(source, product) * .20);
}

function rankProducts(line, products) {
  const source = line.descriptionOriginal || line.sourceLine || line.description || '';
  const sourceMl = contentMl(source);
  const sourceDegree = alcoholDegree(source);
  const requestedId = String(line.matchedOrderProductId || line.productId || '');
  return (products || []).map(product => {
    const productMl = contentMl(product.description);
    const productDegree = alcoholDegree(product.description);
    let score = textSimilarity(source, product.description);
    const reasons = [];
    if (sourceMl && productMl) {
      if (sourceMl === productMl) { score += .22; reasons.push('mismo volumen'); }
      else { score -= .42; reasons.push(`volumen ${sourceMl} ml vs ${productMl} ml`); }
    }
    if (sourceDegree && productDegree) {
      if (Math.abs(sourceDegree - productDegree) <= 1.1) { score += .04; reasons.push('graduación compatible'); }
      else { score -= .07; reasons.push(`graduación informativa ${sourceDegree}° vs ${productDegree}°`); }
    }
    score += variantAdjustment(source, product.description);
    if (String(product.productId) === requestedId) { score += .18; reasons.push('selección sugerida por Gemini'); }
    return {product, score: Math.max(0, Math.min(1, score)), reasons};
  }).sort((a, b) => b.score - a.score);
}

function chooseProduct(line, products) {
  const requestedId = String(line.matchedOrderProductId || line.productId || '');
  const ranked = rankProducts(line, products);
  const best = ranked[0] || {product: null, score: 0, reasons: []};
  const second = ranked[1]?.score || 0;
  const requested = ranked.find(entry => String(entry.product.productId) === requestedId);
  if (requested && requested.score >= .34) return {product: requested.product, candidate: requested.product, score: requested.score, method: 'gemini+catalog-validation', reason: requested.reasons.join(', ')};
  const unique = best.score >= .47 || (best.score >= .38 && best.score - second >= .08);
  return {product: unique ? best.product : null, candidate: best.product, score: best.score, method: unique ? 'catalog-resolver' : 'unmatched', reason: best.reasons.join(', ')};
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

const responseSchema = {
  type: 'OBJECT',
  properties: {
    supplierName: {type: 'STRING'}, supplierRut: {type: 'STRING'}, invoiceNumber: {type: 'STRING'}, invoiceDate: {type: 'STRING'}, currency: {type: 'STRING'},
    documentType: {type: 'STRING'}, documentTypeCode: {type: 'STRING'},
    totals: {
      type: 'OBJECT',
      properties: {net: {type: 'NUMBER'}, freight: {type: 'NUMBER'}, additionalTax: {type: 'NUMBER'}, vat: {type: 'NUMBER'}, other: {type: 'NUMBER'}, total: {type: 'NUMBER'}},
      required: ['net','freight','additionalTax','vat','other','total']
    },
    payment: {
      type: 'OBJECT',
      properties: {
        detected: {type: 'BOOLEAN'}, methodKind: {type: 'STRING'}, methodLabel: {type: 'STRING'}, confidence: {type: 'NUMBER'}, reference: {type: 'STRING'}, paymentDate: {type: 'STRING'}, amount: {type: 'NUMBER'},
        cheque: {
          type: 'OBJECT',
          properties: {serialNumber: {type: 'STRING'}, collectionDate: {type: 'STRING'}, payee: {type: 'STRING'}, amount: {type: 'NUMBER'}, bank: {type: 'STRING'}},
          required: ['serialNumber','collectionDate','payee','amount','bank']
        }
      },
      required: ['detected','methodKind','methodLabel','confidence','reference','paymentDate','amount','cheque']
    },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          code: {type: 'STRING'}, descriptionOriginal: {type: 'STRING'}, quantityCellRaw: {type: 'STRING'}, invoiceQuantity: {type: 'NUMBER'},
          packSize: {type: 'NUMBER'}, units: {type: 'NUMBER'}, contentMl: {type: 'NUMBER'}, alcoholDegree: {type: 'NUMBER'},
          unitPriceNet: {type: 'NUMBER'}, discountPct: {type: 'NUMBER'}, netLineTotal: {type: 'NUMBER'}, freightLine: {type: 'NUMBER'},
          vatLine: {type: 'NUMBER'}, additionalTaxLine: {type: 'NUMBER'}, otherLineCharges: {type: 'NUMBER'}, grossLineTotal: {type: 'NUMBER'},
          finalUnitPrice: {type: 'NUMBER'}, finalUnitPriceRaw: {type: 'STRING'}, finalUnitPriceHeader: {type: 'STRING'},
          matchedOrderProductId: {type: 'STRING'}, matchConfidence: {type: 'NUMBER'}, matchReason: {type: 'STRING'}, notes: {type: 'STRING'},
          isFree: {type: 'BOOLEAN'}, freeReason: {type: 'STRING'}
        },
        required: ['code','descriptionOriginal','quantityCellRaw','invoiceQuantity','packSize','units','contentMl','alcoholDegree','unitPriceNet','discountPct','netLineTotal','freightLine','vatLine','additionalTaxLine','otherLineCharges','grossLineTotal','finalUnitPrice','finalUnitPriceRaw','finalUnitPriceHeader','matchedOrderProductId','matchConfidence','matchReason','notes','isFree','freeReason']
      }
    },
    warnings: {type: 'ARRAY', items: {type: 'STRING'}}
  },
  required: ['supplierName','invoiceNumber','documentType','documentTypeCode','totals','payment','items','warnings']
};

function supplierReaderProfile(raw = {}, context = {}) {
  const label = normalize(`${context.providerName || ''} ${raw.supplierName || ''}`);
  if (/COCA COLA EMBONOR|EMBONOR|CCU|COMPANIA CERVECERIAS UNIDAS|CERVECERIAS UNIDAS/.test(label)) return 'adaptive-line-component-matrix-v2';
  if (/PISQUERA DE CHILE|VINA SAN PEDRO|SAN PEDRO TARAPACA|VSPT/.test(label)) return 'adaptive-final-unit-or-component-matrix-v2';
  return 'adaptive-document-matrix-v2';
}

function buildPrompt(context) {
  const products = (context.products || []).map(product => ({id: String(product.productId), d: String(product.description), u: String(product.unit || 'UNIDAD'), q: numeric(product.orderedQty), pack: orderPackSize(product.unit, product.description)}));
  return `<task>Extrae y coteja documento tributario A contra pedido B y CAT. Responde solo según JSON Schema.</task>
<CAT>${JSON.stringify(products)}</CAT>
<context>proveedor=${String(context.providerName || '')};folio=${String(context.folio || '')};archivo=${String(context.fileName || '')}</context>
<readerProfile>${supplierReaderProfile({}, context)}</readerProfile>
<rules>
- Identifica documentType como FACTURA, BOLETA, GUIA_DESPACHO, NOTA_CREDITO u OTRO y documentTypeCode como 33, 39, 52, 61, 34 o 0.
- Una salida por producto. Excluye flete, impuestos, descuentos, depósitos, garantías y totales.
- quantityCellRaw copia Cantidad; invoiceQuantity sale solo de esa celda.
- packSize sale de X06/X6/1000CCX6/6X350CC. units=invoiceQuantity*packSize.
- Match por marca, familia, variante y volumen. Volumen distinto invalida. ESP=ESPECIAL; TRANS=TRANSPARENTE; ZERO=SIN AZUCAR.
- matchedOrderProductId es un id exacto de CAT o vacío. Nunca inventes.
- DISPLAY=24; 1.5L=6, salvo pack explícito.
- Lee TODAS las columnas monetarias visibles por línea por separado: Precio Unitario, %Desc, Neto Total/Valor, Flete Total, IVA, Adicional/IABA/ILA, otros cargos, bruto de línea y cualquier precio final unitario explícito. Copia las celdas; no fuerces el cierre ni inventes residuos.
- El método de cálculo NO se decide solo por proveedor. Debes reconocer la estructura real de cada factura. Si trae Neto Total + Flete Total + IVA + Adicional, rellena esos cuatro componentes de cada línea: Nuvasto calculará el bruto como suma matricial.
- En facturas Coca-Cola Embonor/CCU es frecuente que NETO del pie ya incluya fletes; conserva totals.net y totals.freight tal como están impresos y deja que Nuvasto determine su relación matemáticamente.
- REGLA DE PRECIO FINAL: si existe una columna explícita llamada 'Total x Unidad', 'Total Unidad' o equivalente, copia ESA celda en finalUnitPrice. finalUnitPriceRaw conserva el texto visible (ej. 14.105,2) y finalUnitPriceHeader conserva literalmente el encabezado leído. No derives ese valor.
- Solo cuando el documento REALMENTE tenga una columna explícita 'Total x Unidad' o equivalente, úsala como precio final autoritativo. No asumas esa columna por el nombre del proveedor: otras facturas del mismo proveedor pueden usar una matriz Neto/Flete/IVA/Adicional.
- No confundas la columna 'Valor' con 'Total x Unidad': 'Valor' normalmente es el neto de la línea después del descuento; NO es el precio final unitario.
- Si no existe o no se puede leer claramente 'Total x Unidad', usa finalUnitPrice=0 y strings vacíos. Nunca inventes el precio final.
- Revisa si el documento contiene información explícita de pago o un cheque. payment.detected=true solo si la evidencia es visible en DOCUMENTO A.
- Para cheque: payment.methodKind='cheque' y extrae cheque.serialNumber, cheque.collectionDate/fecha de cobro o pago, cheque.payee/destinatario, cheque.amount y cheque.bank si está visible.
- No confundas número de factura con serie del cheque ni total de factura con monto del cheque. El cheque puede cubrir un monto parcial.
- Jamás inventes campos de pago. Si un dato no se ve con claridad usa cadena vacía o 0 y agrega un warning. Fechas de pago/cobro en formato YYYY-MM-DD cuando sean legibles.
- Para transferencia, efectivo, tarjeta, depósito u otro medio visible, usa methodKind transfer/cash/card/deposit/other; reference solo si aparece explícitamente.
- isFree=true solo si la línea tiene valor cero, descuento cercano a 100%, o texto SIN CARGO, BONIFICACION, BONIF, GRATIS, MUESTRA o PROMOCIONAL. freeReason explica la señal.
- BOLETA es un tipo de documento y no significa por sí sola que el producto sea gratis. Una bonificación puede venir en factura o guía de despacho.
- Números sin símbolos. Ilegible=0 y warning breve.
</rules>`;
}

async function parseGeminiResponse(response, model) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Gemini HTTP ${response.status}`);
    error.status = response.status; error.model = model; throw error;
  }
  const text = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
  if (!text) throw new Error(`Gemini (${model}) no devolvió contenido estructurado`);
  try { return {data: JSON.parse(text), usage: payload.usageMetadata || null, model}; }
  catch { throw new Error(`Gemini (${model}) devolvió JSON inválido`); }
}

async function callGemini(env, model, invoiceMime, invoiceData, orderMime, orderData, context) {
  const parts = [{text: 'DOCUMENTO A — DOCUMENTO TRIBUTARIO O COMERCIAL'}, {inline_data: {mime_type: invoiceMime, data: invoiceData}}];
  if (orderData) parts.push({text: 'DOCUMENTO B — PEDIDO PDF'}, {inline_data: {mime_type: orderMime || 'application/pdf', data: orderData}});
  parts.push({text: buildPrompt(context)});
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: controller.signal,
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY},
      body: JSON.stringify({contents: [{role: 'user', parts}], generationConfig: {temperature: 0, responseMimeType: 'application/json', responseSchema, maxOutputTokens: 8192}})
    });
    return await parseGeminiResponse(response, model);
  } finally { clearTimeout(timeout); }
}

// Charge each actual provider attempt, including fallbacks and uncertain outcomes.
async function reserveProviderAttempt(env, actor) {
  const limit = planFor(actor.organization.plan).aiDocumentsPerMonth;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new HttpError(429, 'Límite de análisis alcanzado', 'ai_budget_exhausted');
  let result;
  try {
    result = await env.DB.prepare(`
      INSERT INTO usage_counters (org_id,month_key,metric,quantity,updated_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(org_id,month_key,metric) DO UPDATE
      SET quantity=usage_counters.quantity+1,updated_at=excluded.updated_at
      WHERE usage_counters.quantity < ?
    `).bind(actor.orgId,monthKey(),LEGACY_AI_ATTEMPT_METRIC,1,nowIso(),limit).run();
  } catch {
    throw new HttpError(503, 'No se pudo verificar la cuota de análisis', 'ai_budget_unavailable');
  }
  if (result?.meta?.changes === 0) throw new HttpError(429, 'Límite de análisis alcanzado', 'ai_budget_exhausted');
  if (result?.meta?.changes !== 1) throw new HttpError(503, 'No se pudo confirmar la cuota de análisis', 'ai_budget_unavailable');
}

async function callWithFallbacks(env, actor, invoiceMime, invoiceData, orderMime, orderData, context) {
  const models = [env.GEMINI_MODEL || DEFAULT_MODEL, ...FALLBACK_MODELS].filter((value, index, all) => value && all.indexOf(value) === index);
  const attempts = [];
  for (const model of models) {
    await reserveProviderAttempt(env, actor);
    try { return await callGemini(env, model, invoiceMime, invoiceData, orderMime, orderData, context); }
    catch (error) {
      attempts.push({model, error: String(error.message || error), status: error.status || 0});
      const canFallback = !error.status || error.status === 404 || error.status === 400 || error.status >= 500;
      if (!canFallback) break;
    }
  }
  const error = new Error(attempts.map(item => `${item.model}: ${item.error}`).join(' | ') || 'Gemini no respondió');
  error.attempts = attempts; throw error;
}

function documentTypeCode(raw = {}) {
  const explicit = String(raw.documentTypeCode || '').trim();
  if (['33','34','39','52','61'].includes(explicit)) return explicit;
  const label = normalize(raw.documentType || '');
  if (label.includes('GUIA')) return '52';
  if (label.includes('NOTA') && label.includes('CREDITO')) return '61';
  if (label.includes('BOLETA')) return '39';
  if (label.includes('EXENTA')) return '34';
  return label.includes('FACTURA') ? '33' : '0';
}

function cleanDate(value) {const text=String(value||'').trim();return /^\d{4}-\d{2}-\d{2}$/.test(text)?text:'';}
function validatePayment(rawPayment, totals, warnings) {
  const raw=rawPayment&&typeof rawPayment==='object'?rawPayment:{},chequeRaw=raw.cheque&&typeof raw.cheque==='object'?raw.cheque:{};
  const detected=raw.detected===true,kind=['transfer','cheque','cash','card','deposit','other'].includes(String(raw.methodKind||'').toLowerCase())?String(raw.methodKind).toLowerCase():'other';
  const cheque={serialNumber:String(chequeRaw.serialNumber||'').trim().slice(0,120),collectionDate:cleanDate(chequeRaw.collectionDate),payee:String(chequeRaw.payee||'').trim().slice(0,180),amount:Math.max(0,Math.round(numeric(chequeRaw.amount))),bank:String(chequeRaw.bank||'').trim().slice(0,120)};
  const payment={detected,methodKind:detected?kind:'',methodLabel:detected?String(raw.methodLabel||'').trim().slice(0,100):'',confidence:detected?Math.max(0,Math.min(1,numeric(raw.confidence))):0,reference:detected?String(raw.reference||'').trim().slice(0,180):'',paymentDate:detected?cleanDate(raw.paymentDate):'',amount:detected?Math.max(0,Math.round(numeric(raw.amount))):0,cheque:detected&&kind==='cheque'?cheque:{serialNumber:'',collectionDate:'',payee:'',amount:0,bank:''}};
  if(payment.detected&&payment.methodKind==='cheque'){
    if(!cheque.serialNumber)warnings.push('Cheque detectado: número o serie no legible; confirma manualmente.');
    if(!cheque.collectionDate)warnings.push('Cheque detectado: fecha de cobro/pago no legible; confirma manualmente.');
    if(!cheque.payee)warnings.push('Cheque detectado: destinatario no legible; confirma manualmente.');
    if(!cheque.amount)warnings.push('Cheque detectado: monto no legible; confirma manualmente.');
    if(cheque.amount&&totals.total&&Math.abs(cheque.amount-totals.total)>1)warnings.push(`El cheque indica ${cheque.amount} y el total de la factura es ${Math.round(totals.total)}. Puede corresponder a un pago parcial; revisa antes de guardar.`);
    payment.paymentDate=payment.paymentDate||cheque.collectionDate;payment.amount=payment.amount||cheque.amount;
  }
  return payment;
}

function freeLineSignal(line, sourceLine, invoiceQuantity) {
  const text = expandAbbreviations(sourceLine);
  const explicit = line.isFree === true;
  const discount = numeric(line.discountPct) >= 99.5;
  const zero = invoiceQuantity > 0 && numeric(line.netLineTotal) === 0 && numeric(line.grossLineTotal) === 0;
  const keyword = /\b(SIN CARGO|BONIFICACION|BONIF|GRATIS|MUESTRA|PROMOCIONAL|CORTESIA)\b/.test(text);
  return explicit || discount || zero || keyword;
}

function distributeResidual(lines, targetTotal) {
  const fixed = lines.filter(line => !line.isFree && line.printedFinalUnitPrice > 0);
  const adjustable = lines.filter(line => !line.isFree && !(line.printedFinalUnitPrice > 0));
  if (!targetTotal || !adjustable.length) return;
  const fixedTotal = fixed.reduce((sum, line) => sum + line.grossLineTotal, 0);
  const targetAdjustable = Math.max(0, targetTotal - fixedTotal);
  const current = adjustable.reduce((sum, line) => sum + line.grossLineTotal, 0);
  const residual = Math.round(targetAdjustable - current);
  if (Math.abs(residual) <= 1) return;
  const basis = adjustable.reduce((sum, line) => sum + Math.max(0, line.netLineTotal), 0) || adjustable.length;
  let assigned = 0;
  adjustable.forEach((line, index) => {
    const share = index === adjustable.length - 1 ? residual - assigned : Math.round(residual * ((Math.max(0, line.netLineTotal) || 1) / basis));
    line.grossLineTotal = Math.max(0, line.grossLineTotal + share); assigned += share;
  });
}

function validateInvoice(raw, context) {
  const products = context.products || [];
  const totals = {
    net: Math.max(0, numeric(raw.totals?.net)), freight: Math.max(0, numeric(raw.totals?.freight)),
    additionalTax: Math.max(0, numeric(raw.totals?.additionalTax)), vat: Math.max(0, numeric(raw.totals?.vat)),
    other: Math.max(0, numeric(raw.totals?.other)), total: Math.max(0, numeric(raw.totals?.total))
  };
  const warnings = [...(Array.isArray(raw.warnings) ? raw.warnings : [])];
  const payment=validatePayment(raw.payment,totals,warnings);
  const sourceItems = Array.isArray(raw.items) ? raw.items : [];
  const productItems = sourceItems.filter(line => {
    const source = String(line.descriptionOriginal || '').trim();
    if (!isChargeLine(source)) return true;
    warnings.push(`Cargo separado del listado de productos: ${source}`);
    if (!totals.freight && /FLETE|DESPACHO|TRANSPORTE/.test(expandAbbreviations(source))) totals.freight += Math.max(0, Math.round(numeric(line.grossLineTotal) || numeric(line.netLineTotal)));
    return false;
  });

  const lines = productItems.map((line, index) => {
    const sourceLine = String(line.descriptionOriginal || '').trim();
    const invoiceQuantity = parseQuantityCell(line.quantityCellRaw, line.invoiceQuantity);
    const match = chooseProduct(line, products);
    const product = match.product;
    const candidate = match.candidate;
    const explicitPack = explicitPackFromDescription(sourceLine);
    const expectedOrderPack = product ? orderPackSize(product.unit, product.description) : 1;
    let packSize = explicitPack || Math.max(1, numeric(line.packSize) || 1);
    if (product && normalize(product.unit).includes('DISPLAY') && !explicitPack) packSize = expectedOrderPack;
    const units = Math.max(0, invoiceQuantity * packSize);
    const isFree = freeLineSignal(line, sourceLine, invoiceQuantity);
    const finalUnitPriceHeader = String(line.finalUnitPriceHeader || '').trim().slice(0,80);
    const finalUnitPriceRaw = String(line.finalUnitPriceRaw || '').trim().slice(0,80);
    const hasFinalUnitHeader = /TOTAL.*UNIDAD|UNIDAD.*TOTAL/.test(normalize(finalUnitPriceHeader));
    const printedFinalUnitPrice = !isFree && hasFinalUnitHeader ? Math.max(0, numeric(line.finalUnitPrice)) : 0;
    let netLineTotal = Math.max(0, Math.round(numeric(line.netLineTotal)));
    let freightLine = Math.max(0, Math.round(numeric(line.freightLine)));
    let vatLine = Math.max(0, Math.round(numeric(line.vatLine)));
    let additionalTaxLine = Math.max(0, Math.round(numeric(line.additionalTaxLine)));
    let otherLineCharges = Math.max(0, Math.round(numeric(line.otherLineCharges)));
    const componentTotal = netLineTotal + freightLine + vatLine + additionalTaxLine + otherLineCharges;
    let grossLineTotal = Math.max(0, Math.round(numeric(line.grossLineTotal)));
    if (isFree) {netLineTotal = 0; freightLine = 0; vatLine = 0; additionalTaxLine = 0; otherLineCharges = 0; grossLineTotal = 0;}
    else if (printedFinalUnitPrice > 0 && units > 0) grossLineTotal = Math.round(printedFinalUnitPrice * units);
    else if (!grossLineTotal || Math.abs(grossLineTotal - componentTotal) > Math.max(3, componentTotal * .03)) grossLineTotal = componentTotal;
    const receivedOrderQty = product ? units / expectedOrderPack : 0;
    if (!product) warnings.push(`Sin coincidencia segura con el pedido: ${sourceLine || `línea ${index + 1}`}`);
    return {
      id: `gemini-${index + 1}`, code: String(line.code || ''), sourceLine, descriptionOriginal: sourceLine,
      quantityCellRaw: String(line.quantityCellRaw || ''), invoiceQuantity, packageQty: invoiceQuantity, packSize, units,
      contentMl: contentMl(sourceLine) || Math.max(0, numeric(line.contentMl)), alcoholDegree: alcoholDegree(sourceLine) || Math.max(0, numeric(line.alcoholDegree)),
      unitPriceNet: isFree ? 0 : Math.max(0, Math.round(numeric(line.unitPriceNet))), discountPct: Math.max(0, numeric(line.discountPct)),
      netLineTotal, freightLine, vatLine, additionalTaxLine, otherLineCharges, grossLineTotal,
      grossPackPrice: isFree ? 0 : (invoiceQuantity ? Math.round(grossLineTotal / invoiceQuantity) : 0),
      grossUnitPrice: isFree ? 0 : (printedFinalUnitPrice > 0 ? printedFinalUnitPrice : (units ? Math.round(grossLineTotal / units) : 0)),
      printedFinalUnitPrice, finalUnitPrice: printedFinalUnitPrice, finalUnitPriceRaw, finalUnitPriceHeader,
      priceSource: printedFinalUnitPrice > 0 ? 'printed-final-unit' : 'ai-line-components',
      productId: product?.productId || '', suggestedProductId: !product && candidate?.productId ? String(candidate.productId) : '',
      description: product?.description || sourceLine, receivedOrderQty: Number(receivedOrderQty.toFixed(3)), orderPackSize: expectedOrderPack,
      confidence: Math.max(0, Math.min(1, Math.max(numeric(line.matchConfidence), match.score || 0))),
      matchMethod: match.method, matchScore: Number((match.score || 0).toFixed(4)),
      matchReason: String(line.matchReason || match.reason || ''), notes: String(line.notes || ''),
      isFree, freeReason: isFree ? String(line.freeReason || line.notes || 'Producto sin cargo o bonificado') : '', engine: 'gemini'
    };
  }).filter(line => line.sourceLine || line.invoiceQuantity || line.netLineTotal || line.grossLineTotal || line.isFree);

  // r78: no forzar residuos globales; la API canónica reconcilia columnas reales del documento.
  for (const line of lines) {
    line.grossUnitPrice = line.isFree ? 0 : (line.printedFinalUnitPrice > 0 ? line.printedFinalUnitPrice : (line.units ? Math.round(line.grossLineTotal / line.units) : 0));
    line.grossPackPrice = line.isFree ? 0 : (line.invoiceQuantity ? Math.round(line.grossLineTotal / line.invoiceQuantity) : 0);
  }
  if (!lines.length) warnings.push('Gemini no detectó líneas de productos.');
  const pricedLines = lines.filter(line => !line.isFree), printedLines = pricedLines.filter(line => line.printedFinalUnitPrice > 0);
  const printedExtendedTotal = printedLines.reduce((sum,line) => sum + line.printedFinalUnitPrice * line.units, 0);
  const printedTolerance = Math.max(2, totals.total * .0001);
  const printedFinalUnitVerified = printedLines.length > 0 && printedLines.length === pricedLines.length && (!totals.total || Math.abs(totals.total - printedExtendedTotal) <= printedTolerance);
  if (printedLines.length && printedLines.length !== pricedLines.length) warnings.push(`Se leyó Total x Unidad en ${printedLines.length} de ${pricedLines.length} productos; confirma las líneas faltantes.`);
  else if (printedLines.length && !printedFinalUnitVerified) warnings.push(`Los precios Total x Unidad no cierran contra el total impreso (${Math.round(printedExtendedTotal)} vs ${Math.round(totals.total)}); revisa la lectura antes de guardar.`);
  const matched = lines.filter(line => line.productId).length;
  return {
    supplierName: String(raw.supplierName || ''), supplierRut: String(raw.supplierRut || ''), invoiceNumber: String(raw.invoiceNumber || ''),
    invoiceDate: String(raw.invoiceDate || ''), currency: String(raw.currency || 'CLP'), documentType: String(raw.documentType || ''), documentTypeCode: documentTypeCode(raw), totals, payment, lines,
    supplierReaderProfile: supplierReaderProfile(raw, context), finalUnitSummary: {source:'Total x Unidad',read:printedLines.length,total:pricedLines.length,extendedTotal:Number(printedExtendedTotal.toFixed(3)),checksumDelta:totals.total?Number((totals.total-printedExtendedTotal).toFixed(3)):0,verified:printedFinalUnitVerified},
    matchSummary: {matched, unmatched: lines.length - matched, totalInvoiceLines: lines.length, freeLines: lines.filter(line => line.isFree).length},
    warnings: [...new Set(warnings.filter(Boolean))], rawText: JSON.stringify(raw)
  };
}

async function analyze(request, env, origin) {
  // HTTP requests can only obtain an actor through the session boundary.
  await enforceSessionIdlePolicy(request, env);
  const actor = await authenticate(request, env);
  return analyzeAuthorizedInvoice(request, env, actor, origin);
}

// Module-private transport boundary: never exposed as a WorkerEntrypoint or HTTP route.
// Only trusted server callers may supply the actor resolved by their authorization boundary.
export async function analyzeAuthorizedInvoice(request, env, actor, origin = 'null') {
  if (!actor?.orgId || !actor?.userId || actor.organization?.id !== actor.orgId)
    throw new HttpError(403, 'Organización no autorizada', 'forbidden');
  assertMinimumRole(actor.role, ROLES.RECEIVER);
  if (!env.GEMINI_API_KEY) return json({ok: false, error: 'GEMINI_API_KEY no está configurada', code: 'missing_api_key'}, 503, origin);
  const form = await request.formData();
  const invoice = form.get('file');
  const order = form.get('orderFile');
  if (!(invoice instanceof File)) return json({ok: false, error: 'Debes adjuntar el documento', code: 'missing_file'}, 400, origin);
  if (invoice.size > MAX_INVOICE_BYTES) return json({ok: false, error: 'El documento supera 12 MB', code: 'file_too_large'}, 413, origin);
  if (order instanceof File && order.size > MAX_ORDER_BYTES) return json({ok: false, error: 'El PDF del pedido supera 3 MB', code: 'order_too_large'}, 413, origin);
  if (invoice.size + (order instanceof File ? order.size : 0) > MAX_COMBINED_BYTES) return json({ok: false, error: 'Documento y pedido superan 16 MB', code: 'combined_too_large'}, 413, origin);
  let context = {};
  const rawContext = form.get('context');
  if (typeof rawContext !== 'string' || new TextEncoder().encode(rawContext).byteLength > MAX_CONTEXT_BYTES)
    return json({ok: false, error: 'Contexto de pedido inválido', code: 'invalid_context'}, 400, origin);
  try { context = JSON.parse(rawContext); }
  catch { return json({ok: false, error: 'Contexto de pedido inválido', code: 'invalid_context'}, 400, origin); }
  if (!context || typeof context !== 'object' || Array.isArray(context) || typeof context.organizationId !== 'string' || !context.organizationId)
    throw new HttpError(400, 'Organización requerida', 'invalid_context');
  if (context.organizationId !== actor.orgId || (context.orgId !== undefined && context.orgId !== actor.orgId))
    throw new HttpError(403, 'Organización no autorizada', 'forbidden');
  if (context.orderId !== undefined) {
    if (typeof context.orderId !== 'string' || !context.orderId || context.orderId.length > 180)
      throw new HttpError(400, 'Pedido inválido', 'invalid_context');
    const order = await env.DB.prepare('SELECT location_id FROM orders WHERE id=? AND org_id=? LIMIT 1').bind(context.orderId,actor.orgId).first();
    if (!order || (!actor.locationScope.includes('*') && !actor.locationScope.includes(order.location_id)))
      throw new HttpError(403, 'Pedido no autorizado', 'forbidden');
  }
  const invoiceMime = invoice.type || (/\.pdf$/i.test(invoice.name) ? 'application/pdf' : 'image/jpeg');
  if (!/^image\//.test(invoiceMime) && invoiceMime !== 'application/pdf') return json({ok: false, error: 'Usa una imagen o PDF', code: 'unsupported_type'}, 415, origin);
  const invoiceData = toBase64(await invoice.arrayBuffer());
  const orderData = order instanceof File ? toBase64(await order.arrayBuffer()) : '';
  try {
    const result = await callWithFallbacks(env, actor, invoiceMime, invoiceData, order?.type || 'application/pdf', orderData, context);
    return json({ok: true, model: result.model, usage: result.usage, comparedOrderPdf: !!orderData, invoice: validateInvoice(result.data, context)}, 200, origin);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'No se pudo analizar el documento', 'analysis_failed');
  }
}

export default {
  async fetch(request, env) {
    const origin = allowedOrigin(request, env);
    if (!origin) return json({ok: false, error: 'Origen no autorizado'}, 403, 'null');
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: corsHeaders(origin)});
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      const base = {ok: true, service: 'pedidos-pro-ai', geminiConfigured: !!env.GEMINI_API_KEY, model: env.GEMINI_MODEL || DEFAULT_MODEL, resolver: 'catalog-v24-adaptive-price-matrix'};
      return json(base, 200, origin);
    }
    if (request.method === 'POST' && url.pathname === '/v1/invoices/analyze') {
      try { return await analyze(request, env, origin); }
      catch (error) {
        if (error instanceof HttpError) return json({ok: false, error: error.message, code: error.code}, error.status, origin);
        // Do not expose provider errors, document contents or internal authorization failures.
        return json({ok: false, error: 'No se pudo analizar el documento', code: 'analysis_failed'}, 502, origin);
      }
    }
    return json({ok: false, error: 'Ruta no encontrada'}, 404, origin);
  }
};
