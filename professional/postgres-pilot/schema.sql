-- Disposable pilot schema. Never an operational database or a migration of existing D1 data.
CREATE SCHEMA IF NOT EXISTS procurement_pilot;
CREATE TABLE IF NOT EXISTS procurement_pilot.command_receipts (
 org_id text NOT NULL, user_id text NOT NULL, command_key text NOT NULL, request_hash text NOT NULL,
 result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,user_id,command_key)
);
CREATE TABLE IF NOT EXISTS procurement_pilot.drafts (
 org_id text NOT NULL, id uuid NOT NULL, location_id text NOT NULL, cost_center_id text NOT NULL,
 payload jsonb NOT NULL, created_by text NOT NULL, revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,id)
);
CREATE TABLE IF NOT EXISTS procurement_pilot.outbox (
 org_id text NOT NULL, id uuid NOT NULL, aggregate_id uuid NOT NULL, event_type text NOT NULL,
 payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org_id,id), FOREIGN KEY(org_id,aggregate_id) REFERENCES procurement_pilot.drafts(org_id,id)
);
