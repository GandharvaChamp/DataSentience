# DataSentience — Spec (Phase 1 MVP)

Data-center operations platform: monitors synthetic equipment telemetry, detects problems, explains likely root cause (rule-based),
and guides recommendation → approval → work order → vendor email, with humans approving every outward action.

## Roles (code: backend/lib/auth.py ROLES)
- admin (Administrator): everything + Admin page (users/roles, facilities, equipment & dependencies, thresholds, audit log, demo fault injection), vendor CRUD.
- manager (Facility Manager): dashboards, incidents, approve critical (P1) recommendations & work orders, send vendor emails, reports.
- operator (default for new sign-ups): dashboards, incidents, approve NON-critical recs, create work orders (P1 → pending_approval), draft/edit vendor emails, log replies, resolve incidents.
- technician: only Work Orders (assigned to them) + Maintenance calendar + equipment pages; updates status/cost/notes.
First admin = ADMIN_EMAIL (dhanshri.official25@gmail.com) on first verified sign-in. Role stored in `users` (keyed by Clerk user_id).

## Backend (FastAPI, all under /api; routers/ops.py, incidents.py, work.py; engine in lib/engine.py)
- Simulator: asyncio loop every 15s (lib/engine.sim_loop) writes `readings` (TTL 24h) and `facility_readings` (PUE), updates equipment health/status/risk, runs detection.
- Detection: thresholds (collection `thresholds`, type+metric) + z-score outliers (anomaly). Alerts dedupe per (equipment, metric), auto-clear when normal, escalate warning→critical.
- Grouping: alert joins an open incident in same facility whose equipment is within 2 dependency hops; otherwise a CRITICAL alert opens a new incident automatically. Warnings can be turned into an incident manually (POST /alerts/{id}/incident).
- Root cause: rank_causes() scores candidate causes over dependency scope with evidence (normal vs current) → confidence %. Recommendations generated per top cause (P1 = critical).
- Vendor email: draft from template (requires ≥1 approved rec) → edit (staff) → send (manager/admin) via Emergent managed email to the vendor directory address; reply-to = sender's email. Incident → waiting_vendor with sla_due; replies logged manually; overdue SLA → notification.
- Resolve incident: confirm/correct root cause; deactivates demo faults on its equipment.
- Notifications computed on request (critical alerts, pending approvals, overdue SLA, upcoming maintenance 7d).
- Reports: /reports/incidents, /reports/work-orders, /reports/pue (CSV built client-side).
- Assistant: POST /assistant, rule-based intents (PUE, health, risk, alerts, incident #N, equipment tag status, maintenance suggestions); says it can't answer otherwise.

## Seed (lib/seed_data.py, auto on first startup when `facilities` empty)
- DC-A (CRAC-01..03, UPS-01..02, PDU-01..04, RACK-A01..A06, SRV-01..04), DC-B (CRAC-04..05, UPS-03..04, PDU-05..07, RACK-B01..B04, SRV-05..07).
- Deps: rack → CRAC + PDU; PDU → UPS; server → rack.
- Planned faults: CRAC-02 fan_degradation (→ critical incident "Cooling airflow loss at CRAC-02", racks A03/A04 overheating), UPS-03 battery_wear (warning, ramps to critical ~2h), SRV-06 overheating (warning → critical within ~15 min).
- Vendors: CoolTech HVAC (crac, 4h SLA), VoltGuard Power (ups/pdu, 8h), ServerCare (server/rack, 24h) — demo address delivered@resend.dev (Resend test inbox) until real ones are entered.
- 6 resolved historical incidents (#1-#6) with completed work orders; preventive work orders for each CRAC (every 6 mo) and UPS (every 3 mo).

## Frontend (Vite React TS)
Routes: /sign-in, /sign-up, / (dashboard), /facility, /equipment/:id, /incidents (?tab=alerts), /incidents/:id (tabs overview/work/vendor/timeline), /work-orders, /maintenance, /vendors, /reports, /admin.
Facility switcher (localStorage) scopes facility/incidents/work-order views. Assistant drawer + notification bell in header.

## Added features (iteration 2)
- **Manuals & SOPs** (/knowledge, routers/extras.py, lib/kb.py): staff upload PDF/.docx (≤20 MB) → stored in Emergent Object Storage (`datasentience/manuals/<uuid>.<ext>`), text extracted per PDF page / per DOCX heading section, chunked into `kb_chunks` (Mongo text index). GET /kb/search returns passages with document title + location (p. N / § N · heading). Managers/admins soft-delete (is_deleted). Assistant: questions with manual/sop/procedure/steps/"how to" → KB passages first; unknown questions fall back to KB passages; no AI writing (user chose "matching passages only").
- **On-call alert emails** (lib/notify.py): admin picks on-call managers/admins (Admin → On-call, `settings._id=oncall`). One email per event to all on-call (deduped by key in `alert_emails`): critical incident opened/escalated, critical approval waiting (P1 recommendations created; operator-created P1 work order), vendor SLA overdue (checked ~every minute in sim loop). Log visible in Admin → On-call.
- **What-If Simulator** (/what-if, managers/admins, lib/whatif.py): load %, airflow %, CRAC units offline, ramp minutes → projected readings per equipment, ranked by minutes to critical (linear ramp). Read-only, no live changes.
- Test fixtures: /app/tests/fixtures/crac_service_manual.pdf (3 pages: fan belt on p. 2), ups_battery_sop.docx (3 sections).

## Added features (iteration 3)
- **Environment restored**: backend/.env was missing after a pod reset; recreated (DB_NAME=datasentience, fresh seed). Clerk re-provisioned (email+password) → new Clerk app, so test users were recreated via `python backend/tests/make_test_users.py` (writes /tmp/ds_auth.json tokens + sign-in tickets).
- **AI (lib/ai.py, model env LLM_MODEL=gpt-6-luna via EMERGENT_LLM_KEY)** — text only; ranking/confidence stay rule-based; humans approve every action.
  - POST /incidents/{id}/ai-explanation (staff) → stores `incident.ai_explanation {summary, why_top_cause, alternatives, watch_next, model, generated_at, by, top_cause}` + `recommendation.ai_note`; 409 when no causes; 503 when AI fails. UI: "AI explanation" panel on incident Overview (Explain with AI / Rewrite; "outdated" warning when the top cause changed).
  - Vendor email draft: DraftIn.use_ai (default true) → AI writes subject/body (`ai_written`, `ai_model`); falls back to the fixed template with `ai_note` on failure. Still edited + approved/sent by manager/admin. UI checkbox "Write with AI", badge "AI draft"/"Template".
  - POST /assistant/stream (SSE `data: {type: delta|done}`): rule lookup + live snapshot + KB passages → streamed AI answer; falls back to rule answer. `done` carries sources, answered, ai, model. Logged in `assistant_log`. Old POST /assistant (rule-based) kept. GET /ai/status.
- **Vendor email send** response now includes `email_id` (= provider_id) and `sent_by`.
- **Energy & carbon** (lib/energy.py, GET /energy?days=1..40, approvers (admin/manager) only; page /energy "Energy & Carbon" nav): daily kWh = avg kW×24 from facility_readings, IT vs overhead, CO2e = kWh × facility.carbon_kg_per_kwh (default 0.4), cost = kWh × energy_price_usd (default 0.12), 14-day linear forecast over complete days only (today excluded; forecast starts the day after the last complete day), next-30-day forecast, savings if PUE were 1.3, facility comparison. Admin → Facilities edits lighting kW, grid factor and price.
- **Reports**: GET /reports/energy; GET /reports/pdf?kinds=incidents,work_orders,pue,energy&start&end (approvers; reportlab PDF with tables + line charts). Reports page: "Full report PDF" + per-tab PDF buttons, Energy tab, Schedules tab.
- **Scheduled report emails** (lib/schedules.py): `report_schedules` {name, kinds, frequency daily|weekly, weekday 0=Mon, hour UTC, recipient_ids (managers/admins only), active, deleted (soft)}; CRUD /report-schedules (approvers), POST /report-schedules/{id}/send-now, GET /report-runs. Email = headline numbers + link to /reports (the managed email API has no attachments, so the PDF is downloaded in-app). Platform cron `.emergent/crons.yml` "report-emails" hourly → POST /api/cron/reports (Bearer WEBHOOK_CRON_SECRET, 401 otherwise; idempotent by X-Webhook-Id in `cron_runs`); sends each due occurrence once (`report_runs.key` unique), 6 h grace.
- **CSV import** (lib/imports.py, admin only, Admin → "Import CSV" tab): POST /import/equipment and /import/readings (multipart `file`, `dry_run` true|false). Validate-all then all-or-nothing. Equipment columns facility_code,tag,type,name[,model,depends_on (tags ; separated),vendor (name)] → create or update by tag. Readings columns timestamp,equipment_tag,metric,value → `imported_readings` (no TTL; not used for live health). GET /import/batches; GET /equipment/{id}/imported-readings (chart on equipment page when present).
