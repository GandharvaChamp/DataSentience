import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Timer } from "lucide-react";
import { useMeta } from "@/components/FacilityContext";
import { Empty, HealthGauge, PageHeader, Panel, Pill, StateBadge, StatusBadge, SyntheticBadge } from "@/components/ds";
import { MetricChart } from "@/components/charts";
import { apiGet } from "@/lib/api";
import { fmtAgo, fmtDate, scoreColor, usd } from "@/lib/format";
import type { DepRef, EquipmentDetail, ImportedReading } from "@/lib/types";
import { SeriesChart } from "@/components/charts";

const RISK_TONE: Record<string, string> = { low: "ok", medium: "warning", high: "critical", critical: "critical" };

const DepList = ({ items, icon, empty }: { items: DepRef[]; icon: React.ReactNode; empty: string }) => (
  <div className="space-y-1.5">
    {!items.length && <div className="text-xs text-slate-500">{empty}</div>}
    {items.map((d) => (
      <Link key={d.id} to={`/equipment/${d.id}`} data-testid={`dependency-${d.tag}`} className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 transition-colors hover:border-line-2">
        {icon}<span className="font-mono text-sm text-sky-300">{d.tag}</span>
        <span className="flex-1 truncate text-xs text-slate-500">{d.name}</span>
        <span className="font-mono text-xs" style={{ color: scoreColor(d.health) }}>{d.health}</span>
        <StatusBadge status={d.status} />
      </Link>
    ))}
  </div>
);

const PALETTE = ["#06B6D4", "#A78BFA", "#F59E0B", "#10B981", "#F43F5E"];

function ImportedReadings({ id }: { id: string }) {
  const { data: meta } = useMeta();
  const { data: rows = [] } = useQuery({ queryKey: ["imported-readings", id], queryFn: () => apiGet<ImportedReading[]>(`/equipment/${id}/imported-readings`) });
  if (!rows.length) return null;
  const metrics = [...new Set(rows.map((r) => r.metric))];
  const byTs = new Map<string, Record<string, unknown>>();
  rows.forEach((r) => byTs.set(r.ts, { ...(byTs.get(r.ts) ?? { ts: r.ts }), [r.metric]: r.value }));
  return (
    <Panel title={`Imported readings · ${rows.length} points · ${fmtDate(rows[0].ts)} to ${fmtDate(rows[rows.length - 1].ts)}`} testId="equipment-imported-readings">
      <SeriesChart data={[...byTs.values()]} height={220} dated
        lines={metrics.map((m, i) => ({ key: m, name: `${meta?.metrics[m]?.label ?? m} (${meta?.metrics[m]?.unit ?? ""})`, color: PALETTE[i % PALETTE.length] }))} />
      <p className="mt-2 text-[11px] text-slate-500">Uploaded by an administrator from CSV. Shown for reference only; live health and alerts use the simulated feed.</p>
    </Panel>
  );
}

export default function EquipmentPage() {
  const { id = "" } = useParams();
  const { data: meta } = useMeta();
  const { data, isError } = useQuery({ queryKey: ["equipment", id], queryFn: () => apiGet<EquipmentDetail>(`/equipment/${id}`), refetchInterval: 15_000 });
  if (isError) return <Empty testId="equipment-error">Equipment not found or unavailable.</Empty>;
  const e = data?.equipment;
  return (
    <div className="space-y-6">
      <PageHeader title={e ? `${e.tag} · ${e.name}` : "Equipment"}
        sub={<span className="flex flex-wrap items-center gap-2">{data?.facility.name} · {e && meta?.types[e.type]} · {e?.model} <SyntheticBadge /></span>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Panel className="lg:col-span-3" testId="equipment-health-panel">
          <div className="flex flex-col items-center gap-3">
            <HealthGauge score={e?.health ?? 0} label="Health" testId="equipment-health-gauge" />
            <div className="flex gap-2">{e && <StatusBadge status={e.status} testId="equipment-status" />}{e && <Pill tone={RISK_TONE[e.risk_level]} testId="equipment-risk">risk {e.risk_level}</Pill>}</div>
            <div className="w-full space-y-1.5 border-t border-line pt-3 text-xs">
              {Object.entries(e?.last ?? {}).map(([m, v]) => (
                <div key={m} className="flex justify-between"><span className="text-slate-400">{meta?.metrics[m]?.label}</span>
                  <span className="font-mono text-slate-100">{v} <span className="text-slate-500">{meta?.metrics[m]?.unit}</span> <span className="text-slate-600">/ {data?.normal[m]?.toFixed(1)}</span></span></div>
              ))}
              <div className="pt-1 text-[10px] text-slate-500">current / normal · updated {fmtAgo(e?.last_ts)}</div>
            </div>
          </div>
        </Panel>
        <Panel className="lg:col-span-9" title="Trend forecast · last 60 min + next 60 min" testId="equipment-forecast-panel">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {e && data?.forecasts.map((f) => (
              <div key={f.metric} className="rounded-md border border-line p-3">
                <MetricChart equipmentId={e.id} metric={f.metric} label={meta?.metrics[f.metric]?.label ?? f.metric} unit={meta?.metrics[f.metric]?.unit ?? ""}
                  threshold={data.thresholds[f.metric]} forecast={f} testId={`metric-chart-${f.metric}`} />
                <div className="mt-2 flex items-center gap-2 text-xs" data-testid={`time-to-threshold-${f.metric}`}>
                  <Timer className="size-3.5 text-violet-400" />
                  {f.hours_to_threshold === 0 ? <span className="text-rose-300">Already beyond the critical limit</span>
                    : f.hours_to_threshold != null ? <span className="text-amber-200">Critical limit ({f.threshold}) in ~{f.hours_to_threshold < 1 ? `${Math.round(f.hours_to_threshold * 60)} min` : `${f.hours_to_threshold.toFixed(1)} h`}</span>
                      : <span className="text-slate-400">Not trending toward the critical limit</span>}
                  <span className="ml-auto font-mono text-slate-500">{f.slope_per_hour > 0 ? "+" : ""}{f.slope_per_hour}/h</span>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Panel title="Dependencies" testId="equipment-dependencies">
          <div className="mb-1.5 text-[11px] uppercase tracking-wider text-slate-500">Depends on</div>
          <DepList items={data?.upstream ?? []} icon={<ArrowUp className="size-3.5 text-cyan-400" />} empty="No upstream equipment" />
          <div className="mb-1.5 mt-4 text-[11px] uppercase tracking-wider text-slate-500">Feeds</div>
          <DepList items={data?.downstream ?? []} icon={<ArrowDown className="size-3.5 text-violet-400" />} empty="Nothing depends on this" />
          {data?.vendor && <div className="mt-4 border-t border-line pt-3 text-xs text-slate-400">Service vendor: <span className="text-slate-200">{data.vendor.name}</span> · SLA {data.vendor.sla_hours}h</div>}
        </Panel>
        <Panel title="Maintenance history" testId="equipment-maintenance-history">
          <div className="space-y-2">
            {!data?.maintenance.length && <Empty>No maintenance on record.</Empty>}
            {data?.maintenance.map((w) => (
              <div key={w.id} className="rounded-md border border-line px-3 py-2">
                <div className="flex items-center justify-between gap-2"><span className="truncate text-sm">WO-{w.number} · {w.title}</span><StateBadge state={w.status} /></div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500">{fmtDate(w.scheduled_for)} · {w.kind} · {w.assignee_name} · {usd(w.cost_actual ?? w.cost_estimate)}</div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Recent alerts" testId="equipment-alerts">
          <div className="space-y-2">
            {!data?.alerts.length && <Empty>No alerts.</Empty>}
            {data?.alerts.map((a) => (
              <div key={a.id} className="rounded-md border border-line px-3 py-2">
                <div className="flex items-center gap-2"><StatusBadge status={a.severity} /><StateBadge state={a.status} /><span className="font-mono text-[11px] text-slate-500">{fmtAgo(a.created_at)}</span></div>
                <div className="mt-1 text-xs text-slate-300">{a.message}</div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <ImportedReadings id={id} />
    </div>
  );
}
