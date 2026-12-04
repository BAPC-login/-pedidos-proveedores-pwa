// Presentation archival is independent of order status, reception, and accounting.
// At least seven UTC calendar days after delivery (or issue date when not set).
// A document linked after the cutoff does not bring the order back to active work.
export const archiveDeadlineSql=(o='o')=>`date(max(coalesce(date(${o}.delivery_date),date(coalesce(${o}.emitted_at,${o}.sent_at,${o}.created_at))),date(coalesce(${o}.emitted_at,${o}.sent_at,${o}.created_at))),'+7 days')`;
export const noInvoiceArchiveSql=(o='o')=>`(${o}.status NOT IN ('draft','closed','cancelled') AND date('now')>=${archiveDeadlineSql(o)} AND NOT EXISTS(SELECT 1 FROM invoice_order_links al JOIN invoices ai ON ai.id=al.invoice_id AND ai.org_id=al.org_id WHERE al.org_id=${o}.org_id AND al.order_id=${o}.id AND ai.status!='void' AND ai.document_type NOT IN ('61','NC','CREDIT_NOTE') AND date(al.created_at)<${archiveDeadlineSql(o)}))`;
export const historySql=(o='o')=>`(${o}.status IN ('closed','cancelled') OR ${noInvoiceArchiveSql(o)})`;
