-- CANDIDATE ONLY. Do not add to runtime schema or execute remotely until Codex review.
-- Stores commercial learning knowledge, NOT a fiscal document, inventory ledger or AP.
CREATE TABLE commercial_skill_heads_v114(
 tenant_id TEXT NOT NULL, skill_id TEXT NOT NULL, current_revision INTEGER NOT NULL CHECK(current_revision>=1),
 PRIMARY KEY(tenant_id,skill_id)
);
CREATE TABLE commercial_skill_versions_v114(
 tenant_id TEXT NOT NULL,skill_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
 scope_json TEXT NOT NULL CHECK(json_valid(scope_json)), kind TEXT NOT NULL CHECK(kind IN ('freight','discount','surcharge')),
 state TEXT NOT NULL CHECK(state IN ('inferred','validated','automated','in_review','obsolete')),
 valid_from TEXT NOT NULL,valid_to TEXT CHECK(valid_to IS NULL OR valid_to>valid_from),
 model_json TEXT CHECK(model_json IS NULL OR json_valid(model_json)),
 report_json TEXT NOT NULL CHECK(json_valid(report_json)),engine_version TEXT NOT NULL,
 created_by TEXT NOT NULL,approved_by TEXT,created_at TEXT NOT NULL,reason TEXT NOT NULL,
 command_key TEXT NOT NULL,request_hash TEXT NOT NULL,prior_revision INTEGER,
 PRIMARY KEY(tenant_id,skill_id,revision),UNIQUE(tenant_id,command_key),
 FOREIGN KEY(tenant_id,skill_id) REFERENCES commercial_skill_heads_v114(tenant_id,skill_id)
);
CREATE INDEX commercial_skill_scope_v114 ON commercial_skill_versions_v114(tenant_id,scope_json,kind,state,valid_from,valid_to);
CREATE TABLE commercial_skill_evidence_v114(
 tenant_id TEXT NOT NULL,skill_id TEXT NOT NULL,revision INTEGER NOT NULL,
 document_ref TEXT NOT NULL,document_identity TEXT NOT NULL,source_hash TEXT NOT NULL,
 usage TEXT NOT NULL CHECK(usage IN ('training','validation','excluded')),
 PRIMARY KEY(tenant_id,skill_id,revision,document_identity),
 UNIQUE(tenant_id,skill_id,revision,source_hash),
 FOREIGN KEY(tenant_id,skill_id,revision) REFERENCES commercial_skill_versions_v114(tenant_id,skill_id,revision)
);
CREATE TABLE commercial_receipt_observations_v114(
 tenant_id TEXT NOT NULL,id TEXT NOT NULL,receipt_id TEXT NOT NULL,receipt_revision INTEGER NOT NULL,
 scope_json TEXT NOT NULL CHECK(json_valid(scope_json)),document_identity TEXT NOT NULL,source_hash TEXT NOT NULL,
 line_id TEXT NOT NULL,observation_json TEXT NOT NULL CHECK(json_valid(observation_json)),
 created_by TEXT NOT NULL,created_at TEXT NOT NULL,command_key TEXT NOT NULL,request_hash TEXT NOT NULL,
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,command_key),
 UNIQUE(tenant_id,receipt_id,receipt_revision,document_identity,line_id)
);
CREATE INDEX commercial_observation_scope_v114 ON commercial_receipt_observations_v114(tenant_id,scope_json,created_at,id);
-- No cascade into fiscal or inventory data; no historical rewrite.
