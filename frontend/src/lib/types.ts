// Hand-written mirrors of the backend's response shapes (backend/routers/*.py). Keep in sync.
export type Role = "admin" | "manager" | "operator" | "technician";
export type Severity = "critical" | "warning";
export type EqStatus = "ok" | "warning" | "critical";
export type EqType = "rack" | "server" | "crac" | "ups" | "pdu";

export interface Me { user_id: string; email: string; name: string; role: Role; role_label: string }
export interface MetricMeta { label: string; unit: string; category: string }
export interface Meta {
  metrics: Record<string, MetricMeta>;
  types: Record<EqType, string>;
  fault_kinds: Record<string, string>;
  roles: { value: Role; label: string }[];
}
export interface UserRow { user_id: string; email: string; name: string; role: Role; created_at?: string }
export interface UsersResponse { roles: { value: Role; label: string }[]; users: UserRow[] }
export interface Technician { user_id: string; name: string; email: string }

export interface Facility { id: string; code: string; name: string; location: string; lighting_kw: number; it_base_kw?: number; carbon_kg_per_kwh?: number; energy_price_usd?: number }
export interface SubScore { score: number; explain: string[] }
export interface Scores { overall: number; cooling: SubScore; power: SubScore; environment: SubScore; formula: string }
export interface FacilitySummary {
  facility: Facility; scores: Scores; pue: number; it_kw: number; total_kw: number; uptime: number;
  alerts: { critical: number; warning: number }; open_incidents: number; equipment: Record<EqStatus, number>;
}
export interface Equipment {
  id: string; facility_id: string; tag: string; type: EqType; name: string; depends_on: string[];
  vendor_id: string | null; model: string; installed: string; last: Record<string, number>; last_ts?: string;
  health: number; status: EqStatus; risk: number; risk_level: string; facility_code?: string;
}
export interface Alert {
  id: string; facility_id: string; equipment_id: string; equipment_tag: string; metric: string; kind: "threshold" | "anomaly";
  severity: Severity; value: number; threshold: number | null; status: "open" | "acknowledged" | "cleared";
  created_at: string; updated_at: string; incident_id: string | null; message: string; facility_code?: string;
}
export interface Dashboard { facilities: FacilitySummary[]; at_risk: Equipment[]; recent_alerts: Alert[]; synthetic: boolean; generated_at: string }
export interface PowerPoint { ts: string; pue: number; it_kw: number; total_kw: number }
export interface EnvPoint { ts: string; inlet_temp: number; max_inlet_temp: number; humidity: number }
export interface FacilityOverview extends FacilitySummary {
  equipment_list: Equipment[]; alert_list: Alert[]; maintenance: WorkOrder[]; power_series: PowerPoint[];
}

export interface DepRef { id: string; tag: string; type: EqType; name: string; status: EqStatus; health: number }
export interface Forecast { metric: string; points: { ts: string; value: number }[]; slope_per_hour: number; hours_to_threshold: number | null; threshold: number | null }
export interface ThresholdRef { warning: number; critical: number; direction: "high" | "low" }
export interface Vendor {
  id: string; name: string; contact_name: string; email: string; phone: string; services: EqType[]; sla_hours: number;
  equipment_count?: number; open_work_orders?: number; emails_sent?: number;
}
export interface EquipmentDetail {
  equipment: Equipment; facility: Facility; vendor: Vendor | null; upstream: DepRef[]; downstream: DepRef[];
  maintenance: WorkOrder[]; alerts: Alert[]; forecasts: Forecast[]; thresholds: Record<string, ThresholdRef>; normal: Record<string, number>;
}
export type Reading = { ts: string } & Record<string, number | string>;

export interface Evidence { equipment_id: string; tag: string; metric: string; label: string; unit: string; normal: number; current: number; deviation_pct: number }
export interface RootCause { key: string; label: string; equipment_id: string; equipment_tag: string; confidence: number; evidence: Evidence[] }
export interface AnalysisStep { title: string; detail: string; data: { equipment_id?: string; metric?: string } }
export type IncidentStatus = "open" | "investigating" | "waiting_vendor" | "resolved";
export interface Incident {
  id: string; number: number; facility_id: string; severity: Severity; status: IncidentStatus; title: string;
  equipment_ids: string[]; alert_ids: string[]; primary_equipment_id: string; root_causes: RootCause[];
  analysis_steps?: AnalysisStep[]; created_at: string; updated_at: string; opened_by: string; sla_due: string | null;
  resolved_at?: string; resolution: { confirmed: boolean; actual_cause: string; note: string; by?: string } | null; facility_code?: string;
  analysis_at?: string; ai_explanation?: AiExplanation | null;
}
export interface AiExplanation {
  summary: string; why_top_cause: string; alternatives: string; watch_next: string; model: string; generated_at: string;
  by: string | null; analysis_at: string | null; top_cause: string;
}
export interface Recommendation {
  id: string; incident_id: string; cause_key: string; equipment_id: string; equipment_tag: string; action: string;
  priority: "P1" | "P2" | "P3"; effort: string; assign_hint: "vendor" | "technician"; critical: boolean;
  status: "pending" | "approved" | "rejected"; decided_by: string | null; decided_at: string | null; reason: string | null; work_order_id: string | null;
  ai_note?: string;
}
export interface WorkOrder {
  id: string; number: number; title: string; description: string; facility_id: string; equipment_id: string; equipment_tag: string;
  incident_id: string | null; recommendation_id: string | null; kind: "reactive" | "preventive"; priority: "P1" | "P2" | "P3";
  critical: boolean; approval: "not_required" | "pending" | "approved"; status: "pending_approval" | "scheduled" | "in_progress" | "completed" | "cancelled";
  assignee_type: "technician" | "vendor"; assignee_id: string; assignee_name: string; scheduled_for: string;
  cost_estimate: number; cost_actual: number | null; recurrence_months: number | null; created_at: string; completed_at: string | null;
  notes: { ts: string; by: string; text: string }[];
}
export interface VendorEmail {
  id: string; incident_id: string; incident_number: number; vendor_id: string; vendor_name: string; to: string;
  work_order_id: string | null; subject: string; body: string; status: "draft" | "sent" | "replied"; created_by: string;
  created_at: string; sent_at: string | null; sla_due: string | null; replies: { ts: string; note: string; logged_by: string }[];
  provider_id?: string; email_id?: string; sent_by?: string; ai_written?: boolean; ai_model?: string | null; ai_note?: string | null;
}
export interface IncidentDetail {
  incident: Incident; facility: Facility; equipment: Equipment[]; alerts: Alert[]; recommendations: Recommendation[];
  work_orders: WorkOrder[]; emails: VendorEmail[]; sla_overdue: boolean;
}
export interface TimelineEvent { id: string; incident_id: string; ts: string; kind: string; title: string; detail: string; data: { equipment_id?: string; metric?: string } }
export interface NotificationItem { id: string; kind: "critical_alert" | "sla_overdue" | "pending_approval" | "maintenance"; title: string; detail: string; ts: string; link: string; unread: boolean }
export interface Notifications { items: NotificationItem[]; unread: number }
export interface Threshold { id: string; equipment_type: EqType; metric: string; warning: number; critical: number; direction: "high" | "low" }
export interface AuditEntry { id: string; ts: string; action: string; target: string; detail: string; user_id: string; user_name: string }
export interface Fault { id: string; equipment_id: string; kind: string; start: string; active: boolean; equipment_tag: string; label: string }
export interface KbCitation { doc_id: string; title: string; location: string; score: number; snippet: string }
export interface AssistantReply { answer: string; sources: string[]; answered: boolean; citations?: KbCitation[] }
export type AssistantEvent =
  | { type: "delta"; text: string }
  | { type: "done"; sources: string[]; answered: boolean; ai: boolean; model: string | null; citations: KbCitation[] };
export interface AiStatus { enabled: boolean; model: string }
export interface KbDocument {
  id: string; title: string; original_filename: string; content_type: string; size: number; equipment_type: EqType | null;
  pages: number; passages: number; uploaded_by: string; created_at: string;
}
export interface OnCall { user_ids: string[]; eligible: { user_id: string; name: string; email: string; role: Role }[] }
export interface AlertEmail { id: string; key: string; kind: "critical_incident" | "critical_approval" | "sla_overdue"; subject: string; ts: string; recipients: string[]; status: "pending" | "sent" | "failed" | "skipped"; error: string | null }
export interface WhatIfChange { metric: string; label: string; unit: string; current: number; projected: number; critical: number | null; severity: Severity | null }
export interface WhatIfRow {
  equipment_id: string; tag: string; type: EqType; type_label: string; current_health: number; current_status: EqStatus;
  projected_health: number; projected_status: EqStatus | "offline"; minutes_to_critical: number | null; failing_metric: string | null; changes: WhatIfChange[];
}
export interface WhatIfResult { results: WhatIfRow[]; failing: number; warning: number; ramp_minutes: number }

export interface IncidentReportRow { number: number; facility: string; title: string; severity: Severity; status: IncidentStatus; created_at: string; resolved_at: string | null; hours_to_resolve: number | null; root_cause: string; cause_confirmed: boolean | null }
export interface WorkOrderReportRow { number: number; title: string; equipment: string; kind: string; priority: string; status: string; assignee: string; scheduled_for: string; cost_estimate: number; cost_actual: number | null }
export interface PueReport { facilities: string[]; rows: ({ date: string } & Record<string, number | string>)[] }

export interface EnergyDay { date: string; total_kwh: number; it_kwh: number; overhead_kwh: number; pue: number; co2_kg: number; cost_usd: number }
export interface EnergyForecastDay { date: string; total_kwh: number; pue: number; co2_kg: number; cost_usd: number }
export interface FacilityEnergy {
  facility: { id: string; code: string; name: string }; carbon_kg_per_kwh: number; energy_price_usd: number;
  daily: EnergyDay[]; forecast: EnergyForecastDay[];
  totals: { total_kwh: number; it_kwh: number; overhead_kwh: number; co2_tonnes: number; cost_usd: number; avg_pue: number; days: number };
  trend: { kwh_per_day_change: number; pue_per_day_change: number; next_30d_kwh: number; next_30d_co2_tonnes: number };
  savings_at_pue_1_3: { kwh: number; co2_tonnes: number; cost_usd: number };
}
export interface EnergyOverview { days: number; facilities: FacilityEnergy[]; generated_at: string; synthetic: boolean }

export type ReportKind = "incidents" | "work_orders" | "pue" | "energy";
export interface ScheduleInput {
  name: string; kinds: ReportKind[]; frequency: "daily" | "weekly"; weekday: number; hour: number; recipient_ids: string[]; active: boolean;
}
export interface ReportSchedule extends ScheduleInput {
  id: string; created_by: string | null; created_at: string; last_run_at: string | null; last_status: string | null;
  description: string; next_run_at: string | null;
}
export interface ScheduleList { schedules: ReportSchedule[]; eligible: { user_id: string; name: string; email: string; role: Role }[] }
export interface ReportRun {
  id: string; key: string; schedule_id: string; schedule_name: string; trigger: "schedule" | "manual"; ts: string;
  range_start: string; range_end: string; recipients: string[]; status: "pending" | "sent" | "failed" | "skipped" | "duplicate"; error: string | null;
}

export interface ImportRowBase { row: number; errors: string[] }
export interface EquipmentImportRow extends ImportRowBase {
  tag: string; type: string; name: string; model: string; facility_code: string; depends_on: string[]; vendor: string; action: "create" | "update";
}
export interface ReadingImportRow extends ImportRowBase { equipment_tag: string; metric: string; value: number | null; ts: string }
export interface ImportBatch { id: string; kind: "equipment" | "readings"; filename: string; rows: number; ts: string; by: string; summary: string }
export interface ImportResult<R extends ImportRowBase> {
  rows: R[]; errors: R[]; total: number; valid: number; invalid: number; imported: boolean; batch?: ImportBatch;
  creates?: number; updates?: number; equipment?: string[]; range?: [string, string] | null;
}
export interface ImportedReading { metric: string; value: number; ts: string }
