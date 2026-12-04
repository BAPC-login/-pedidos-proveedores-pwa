-- Explicit migration: apply only to a verified target after backup and authorization.
CREATE TABLE IF NOT EXISTS purchase_contexts (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id),
 location_id TEXT NOT NULL REFERENCES locations(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 kind TEXT NOT NULL CHECK(kind IN ('event','routine','project')),
 status TEXT NOT NULL DEFAULT 'planning' CHECK(status IN ('planning','active','closed')),
 starts_on TEXT NOT NULL, ends_on TEXT NOT NULL,
 budget_clp INTEGER NOT NULL DEFAULT 0 CHECK(budget_clp>=0),
 revision INTEGER NOT NULL DEFAULT 1,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(org_id,id)
);
CREATE TABLE IF NOT EXISTS purchase_context_order_links (
 org_id TEXT NOT NULL, context_id TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id),
 linked_by TEXT NOT NULL, linked_at TEXT NOT NULL,
 PRIMARY KEY(org_id,order_id), FOREIGN KEY(org_id,context_id) REFERENCES purchase_contexts(org_id,id)
);
CREATE TABLE IF NOT EXISTS purchase_context_invoice_links (
 org_id TEXT NOT NULL, context_id TEXT NOT NULL, invoice_id TEXT NOT NULL REFERENCES invoices(id),
 linked_by TEXT NOT NULL, linked_at TEXT NOT NULL,
 PRIMARY KEY(org_id,invoice_id), FOREIGN KEY(org_id,context_id) REFERENCES purchase_contexts(org_id,id)
);
CREATE INDEX IF NOT EXISTS idx_purchase_context_scope_v111 ON purchase_contexts(org_id,location_id,status,starts_on,id);
CREATE INDEX IF NOT EXISTS idx_purchase_context_orders_v111 ON purchase_context_order_links(org_id,context_id,order_id);
CREATE INDEX IF NOT EXISTS idx_purchase_context_invoices_v111 ON purchase_context_invoice_links(org_id,context_id,invoice_id);
