import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { format, subDays } from "date-fns";
import { Download, FileText } from "lucide-react";
import ReportSchedules from "@/components/ReportSchedules";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Empty, Kpi, PageHeader, Panel, StateBadge, StatusBadge, SyntheticBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiBlob, apiGet, errorMessage, saveBlob } from "@/lib/api";
import { downloadCsv, fmtTime, usd } from "@/lib/format";
import type { EnergyOverview, IncidentReportRow, PueReport, ReportKind, WorkOrderReportRow } from "@/lib/types";

const COLORS = ["#06B6D4", "#8B5CF6", "#F59E0B", "#10B981"];

export default function Reports() {
  const [start, setStart] = useState(format(subDays(new Date(), 30), "yyyy-MM-dd"));
  const [end, setEnd] = useState(format(new Date(), "yyyy-MM-dd"));
  const qs = `start=${encodeURIComponent(new Date(start + "T00:00:00").toISOString())}&end=${encodeURIComponent(new Date(end + "T23:59:59").toISOString())}`;
  const { data: inc = [] } = useQuery({ queryKey: ["report-incidents", qs], queryFn: () => apiGet<IncidentReportRow[]>(`/reports/incidents?${qs}`) });
  const { data: wos = [] } = useQuery({ queryKey: ["report-wos", qs], queryFn: () => apiGet<WorkOrderReportRow[]>(`/reports/work-orders?${qs}`) });
  const { data: pue } = useQuery({ queryKey: ["report-pue", qs], queryFn: () => apiGet<PueReport>(`/reports/pue?${qs}`) });
  const { data: energy } = useQuery({ queryKey: ["report-energy", qs], queryFn: () => apiGet<EnergyOverview>(`/reports/energy?${qs}`) });
  const pdf = useMutation({
    mutationFn: async (kinds: ReportKind[]) => saveBlob(await apiBlob(`/reports/pdf?kinds=${kinds.join(",")}&${qs}`), `datasentience_${kinds.length === 4 ? "report" : kinds.join("_")}_${start}_${end}.pdf`),
    onSuccess: () => toast.success("PDF downloaded"), onError: (e) => toast.error(errorMessage(e)),
  });
  const pdfBtn = (kinds: ReportKind[], testId: string) => (
    <Button size="sm" variant="outline" disabled={pdf.isPending} onClick={() => pdf.mutate(kinds)} data-testid={testId}><FileText className="size-3.5" /> PDF</Button>
  );
  const resolved = inc.filter((i) => i.hours_to_resolve != null);
  const mttr = resolved.length ? resolved.reduce((s, i) => s + (i.hours_to_resolve ?? 0), 0) / resolved.length : 0;
  const spend = wos.reduce((s, w) => s + (w.cost_actual ?? 0), 0);
  const confirmed = inc.filter((i) => i.cause_confirmed != null);
  const accuracy = confirmed.length ? Math.round((confirmed.filter((i) => i.cause_confirmed).length / confirmed.length) * 100) : null;
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" sub={<span className="flex items-center gap-2">Incident summary, work orders, PUE, energy & carbon · CSV and PDF export · scheduled emails <SyntheticBadge /></span>}
        actions={<div className="flex items-end gap-2">
          <div className="grid gap-1"><Label className="text-xs">From</Label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} data-testid="report-start-input" /></div>
          <div className="grid gap-1"><Label className="text-xs">To</Label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} data-testid="report-end-input" /></div>
          <Button disabled={pdf.isPending} onClick={() => pdf.mutate(["incidents", "work_orders", "pue", "energy"])} data-testid="export-full-pdf"><FileText className="size-4" /> {pdf.isPending ? "Building PDF…" : "Full report PDF"}</Button>
        </div>} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Incidents" value={inc.length} testId="report-kpi-incidents" />
        <Kpi label="Mean time to resolve" value={`${mttr.toFixed(1)} h`} />
        <Kpi label="Maintenance spend" value={usd(spend)} testId="report-kpi-spend" />
        <Kpi label="Root cause confirmed" value={accuracy == null ? "—" : `${accuracy}%`} sub="of resolved incidents" />
      </div>
      <Tabs defaultValue="incidents">
        <TabsList>
          <TabsTrigger value="incidents" data-testid="report-tab-incidents">Incident summary</TabsTrigger>
          <TabsTrigger value="wos" data-testid="report-tab-wos">Work-order history</TabsTrigger>
          <TabsTrigger value="pue" data-testid="report-tab-pue">PUE trend</TabsTrigger>
          <TabsTrigger value="energy" data-testid="report-tab-energy">Energy & carbon</TabsTrigger>
          <TabsTrigger value="schedules" data-testid="report-tab-schedules">Schedules</TabsTrigger>
        </TabsList>
        <TabsContent value="incidents" className="mt-4">
          <Panel title="Incidents" bodyClass="p-0" action={<div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => downloadCsv(`incidents_${start}_${end}.csv`, inc as unknown as Record<string, unknown>[])} data-testid="export-incidents-csv"><Download className="size-3.5" /> CSV</Button>{pdfBtn(["incidents"], "export-incidents-pdf")}</div>}>
            {!inc.length ? <div className="p-4"><Empty>No incidents in this range.</Empty></div> : (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["#", "Facility", "Title", "Severity", "Status", "Opened", "Hours to resolve", "Root cause"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
                <tbody>{inc.map((i) => (
                  <tr key={i.number} className="border-b border-line/60"><td className="px-4 py-2 font-mono text-slate-400">#{i.number}</td><td className="px-4 py-2 font-mono">{i.facility}</td>
                    <td className="px-4 py-2">{i.title}</td><td className="px-4 py-2"><StatusBadge status={i.severity} /></td><td className="px-4 py-2"><StateBadge state={i.status} /></td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-400">{fmtTime(i.created_at)}</td><td className="px-4 py-2 font-mono">{i.hours_to_resolve ?? "—"}</td>
                    <td className="px-4 py-2 text-xs text-slate-400">{i.root_cause}{i.cause_confirmed === false ? " (corrected)" : ""}</td></tr>
                ))}</tbody></table></div>)}
          </Panel>
        </TabsContent>
        <TabsContent value="wos" className="mt-4">
          <Panel title="Work orders" bodyClass="p-0" action={<div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => downloadCsv(`work_orders_${start}_${end}.csv`, wos as unknown as Record<string, unknown>[])} data-testid="export-wos-csv"><Download className="size-3.5" /> CSV</Button>{pdfBtn(["work_orders"], "export-wos-pdf")}</div>}>
            {!wos.length ? <div className="p-4"><Empty>No work orders in this range.</Empty></div> : (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["WO", "Title", "Equipment", "Kind", "Priority", "Assignee", "Scheduled", "Est.", "Actual", "Status"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
                <tbody>{wos.map((w) => (
                  <tr key={w.number} className="border-b border-line/60"><td className="px-4 py-2 font-mono text-slate-400">WO-{w.number}</td><td className="px-4 py-2">{w.title}</td><td className="px-4 py-2 font-mono">{w.equipment}</td>
                    <td className="px-4 py-2 text-xs">{w.kind}</td><td className="px-4 py-2 font-mono text-xs">{w.priority}</td><td className="px-4 py-2 text-xs">{w.assignee}</td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-400">{fmtTime(w.scheduled_for)}</td><td className="px-4 py-2 font-mono text-xs">{usd(w.cost_estimate)}</td>
                    <td className="px-4 py-2 font-mono text-xs">{usd(w.cost_actual)}</td><td className="px-4 py-2"><StateBadge state={w.status} /></td></tr>
                ))}</tbody></table></div>)}
          </Panel>
        </TabsContent>
        <TabsContent value="pue" className="mt-4">
          <Panel title="Daily average PUE" action={<div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => downloadCsv(`pue_${start}_${end}.csv`, (pue?.rows ?? []) as Record<string, unknown>[])} data-testid="export-pue-csv"><Download className="size-3.5" /> CSV</Button>{pdfBtn(["pue"], "export-pue-pdf")}</div>} testId="pue-trend-chart">
            {!pue?.rows.length ? <Empty>No readings in this range.</Empty> : (
              <div style={{ height: 320 }}><ResponsiveContainer width="100%" height="100%">
                <LineChart data={pue.rows} margin={{ top: 6, right: 12, left: -8, bottom: 0 }}>
                  <CartesianGrid stroke="#1E293B" vertical={false} />
                  <XAxis dataKey="date" stroke="#475569" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="#475569" fontSize={11} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
                  <Tooltip contentStyle={{ background: "#1A2234", border: "1px solid #334155", borderRadius: 6, fontSize: 12 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {pue.facilities.map((f, i) => <Line key={f} type="monotone" dataKey={f} stroke={COLORS[i % COLORS.length]} strokeWidth={2} dot={false} />)}
                </LineChart>
              </ResponsiveContainer></div>)}
          </Panel>
        </TabsContent>
        <TabsContent value="energy" className="mt-4">
          <Panel title="Energy & carbon by facility" bodyClass="p-0" testId="report-energy-panel"
            action={<div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => downloadCsv(`energy_${start}_${end}.csv`, (energy?.facilities ?? []).flatMap((f) => f.daily.map((d) => ({ facility: f.facility.code, ...d }))))} data-testid="export-energy-csv"><Download className="size-3.5" /> CSV</Button>{pdfBtn(["energy"], "export-energy-pdf")}</div>}>
            {!energy?.facilities.length ? <div className="p-4"><Empty>No meter readings in this range.</Empty></div> : (
              <div className="overflow-x-auto"><table className="w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["Facility", "Energy (kWh)", "Overhead (kWh)", "Avg PUE", "CO₂e (t)", "Cost", "Next 30 d (kWh)"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
                <tbody>{energy.facilities.map((f) => (
                  <tr key={f.facility.id} className="border-b border-line/60" data-testid={`report-energy-row-${f.facility.code}`}><td className="px-4 py-2 font-mono text-sky-300">{f.facility.code}</td>
                    <td className="px-4 py-2 font-mono">{f.totals.total_kwh.toLocaleString("en-US", { maximumFractionDigits: 0 })}</td><td className="px-4 py-2 font-mono">{f.totals.overhead_kwh.toLocaleString("en-US", { maximumFractionDigits: 0 })}</td>
                    <td className="px-4 py-2 font-mono">{f.totals.avg_pue}</td><td className="px-4 py-2 font-mono text-emerald-300">{f.totals.co2_tonnes}</td><td className="px-4 py-2 font-mono">{usd(f.totals.cost_usd)}</td>
                    <td className="px-4 py-2 font-mono text-violet-300">{f.trend.next_30d_kwh.toLocaleString("en-US")}</td></tr>
                ))}</tbody></table></div>)}
          </Panel>
        </TabsContent>
        <TabsContent value="schedules" className="mt-4"><ReportSchedules /></TabsContent>
      </Tabs>
    </div>
  );
}
