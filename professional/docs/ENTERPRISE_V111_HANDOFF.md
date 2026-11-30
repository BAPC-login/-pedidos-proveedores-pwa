# NUVASTO Pedidos v111 — local-first handoff
Baseline dev/local-first-pedidos-v110 (9c7c81108fa6), developed on dev/local-enterprise-foundation-v111.
Release candidate 2026.11.29.111; not deployed. Budget: zero incremental infrastructure spend. Existing D1 remains the sole authority. No remote migration, data export, API-key configuration, paid provisioning, develop/main merge or production deployment was authorized by this iteration.

## Implemented changes
- Canonical catalog read service, tenant/location constraints and bounded product cursor. Legacy array endpoints delegate to the same service and fail explicitly at their safety bounds; no silent relation truncation.
- Master order mounts a progressive subset, debounced search, selected-only filter, demand-driven cached source requests. Catalog cards include historical pack/minimum/multiple-aware supplier comparison. No current offer, availability or freight claim.
- Dashboard action shortcuts; signed credit notes; deduplicated document/center associations; financial authorization guard and fail-closed handling of incomplete allocation scope. Whole-document totals associated with multiple centers are non-additive; a category match does not imply line-level allocation. Location-filtered financial timelines may be unavailable rather than falsely showing global data.
- Formal purchase contexts, dates, budgets, order/invoice links, audit; feature flag PURCHASE_CONTEXTS_ENABLED and explicit migration 0015. Local runner applies it only against fake D1. Event screen supports create/list and document association, not a full editing/closing workflow or event-specific price separation.
- Scoped offline replay, stale response protection, document cache identity/revision, atomic order-file idempotency and document-analysis attempt fencing. Existing unscoped offline operations are not automatically replayed; reconciliation UI still needed.
- Request-local SQL metadata and client p50/p95/p99 (local sample data; no production benchmark).
- Agent Connect STDIO: ten bounded read-only tools for synthetic QA, including comparison and event budgets, no model API or model API key. The external host needs its own compatible account and available usage. No direct ChatGPT integration, no production remote transport, no mutation tools.
- PostgreSQL pilot: transactional command receipt, draft and outbox, duplicate-request hash and rollback. It uses a separate synthetic schema and is NOT a full D1 port or a second production source of truth.

## Run locally
From professional: Node 22, npm install --ignore-scripts --no-audit --no-fund; npm run dev:local (separate terminal); npm run qa:local (seed, explicitly apply local migration, order/invoice journey and local API smoke). Install Playwright and engines before npm run qa:local:browser. All scripts must verify the loopback marker; do not supply real data or remote credentials.
npm run verify checks generated release files, syntax, legacy gates and new SQLite tests. Agent: npm install --prefix agent --ignore-scripts --no-audit --no-fund; npm test --prefix agent. PostgreSQL: docker compose -f postgres-pilot/compose.yaml up -d; npm install --prefix postgres-pilot --ignore-scripts --no-audit --no-fund; npm test --prefix postgres-pilot; stop container when finished.
GitHub Actions workflow local-enterprise-v111.yml runs only the isolated branch on standard hosted runners and uses synthetic services. It has no Cloudflare deploy steps or model secrets.

## Remaining acceptance / roadmap, not claimed complete
1. True cursor-driven UI for all catalog screens; virtual scrolling, scoped read caches, smaller bootstrap and indexed query plans across 100/1k/5k/10k data scales. Validate D1 rows read/total and p95/p99 against representative data with authorization and a strict read budget.
2. Full design-system consolidation, progressive TypeScript/React/Vite migration, role-specific accessibility, repeated order templates, inventory/POS-backed reorder logic, forecasts, supplier scorecard, ABC, quote requests, event price/discount separation and lifecycle. Do not invent demand based on purchase history alone.
3. End-to-end role matrix for every command/read, atomic reception and payment allocation under concurrent requests, line-level financial attribution, signed credit accounting, SII/DTE signature validation, deterministic invoice OCR and recovery. Existing Gemini extraction remains unchanged and disabled in local lab.
4. Real MCP host acceptance with STDIO; later remote OAuth and least-privilege scopes per organization/location, token revocation and budgets. Draft/emit/payment operations require canonical command validation, preview/approval, idempotency and audit. Never expose SQL or admin credentials.
5. Coordinate R-System issue #149 and common PostgreSQL/TypeScript authority; full schema mapping, migration/backfill, reconciliation, dual-read validation only, rollback and isolation gates. No second authoritative writes. Keep R2 files. No Cloud Run/Cloud SQL provisioning until explicit cost/architecture approval.
6. Before any remote promotion: current branch SHA and all checks green; review changes with product owner; backup/restore proof; inspect schema/version and apply explicit approved DEV migration only (flag off until verified); test DEV with synthetic tenant and budget; physical iPhone/desktop acceptance; inspect finance/tenant negative tests and rollback. Require approval before main/production. D1 quota restoration alone does not satisfy these gates.

## GO/NO-GO
GO: isolated code candidate and repeatable synthetic lab.
NO-GO: automatic deploy, remote schema write, data migration, production agent, commercial readiness. Report actual workflow results at handoff; green earlier runs do not certify later commits.
