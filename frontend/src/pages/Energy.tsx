import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Leaf, TrendingDown, TrendingUp } from "lucide-react";
import { Area, Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Empty, Kpi, PageHeader, Panel, SyntheticBadge } from "@/components/ds";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiGet } from "@/lib/api";
import { usd } from "@/lib/format";
import type { EnergyOverview, FacilityEnergy } from "@/lib/types";
import { cn } from "@/lib/utils";

const AXIS = { stroke: "#475569", fontSize: 11, tickLine: false, axisLine: false } as const;
const TT = { contentStyle: { background: "#1A2234", border: "1px solid #334155", borderRadius: 6, fontSize: 12 }, labelStyle: { color: "#94A3B8" } };
const RANGES: Record<string, string> = { "7": "Last 7 days", "14": "Last 14 days", "30": "Last 30 days" };
const n0 = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });

function Trend({ value, unit, testId }: { value: number; unit: string; testId: string }) {
  const up = value > 0.0001;
  const flat = Math.abs(value) <= 0.0001;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span data-testid={testId} className={cn("inline-flex items-center gap-1 font-mono text-xs", flat ? "text-slate-400" : up ? "text-rose-300" : "text-emerald-300")}>
      {!flat && <Icon className="size-3.5" />}{flat ? "flat" : `${value > 0 ? "+" : ""}${value} ${unit}/day`}
    </span>
  );
}

function FacilityBlock({ f }: { f: FacilityEnergy }) {
  const chart = [
    ...f.daily.map((d) => ({ date: d.date.slice(5), it: d.it_kwh, overhead: d.overhead_kwh, pue: d.pue })),
    ...f.forecast.map((d) => ({ date: d.date.slice(5), forecast: d.total_kwh, pue_forecast: d.pue })),
  ];
  return (
    <section className="space-y-4" data-testid={`energy-facility-${f.facility.code}`}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-heading text-lg font-semibold">{f.facility.name}</h2>
        <span className="font-mono text-xs text-slate-500">{f.carbon_kg_per_kwh} kg CO₂e/kWh · ${f.energy_price_usd}/kWh</span>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Energy used" value={`${n0(f.totals.total_kwh / 1000)} MWh`} sub={`${f.totals.days} days`} testId={`energy-kpi-total-${f.facility.code}`} />
        <Kpi label="Cooling & overhead" value={`${n0(f.totals.overhead_kwh / 1000)} MWh`} sub={`${Math.round((f.totals.overhead_kwh / Math.max(1, f.totals.total_kwh)) * 100)}% of total`} />
        <Kpi label="Carbon (CO₂e)" value={`${f.totals.co2_tonnes} t`} sub={<Trend value={f.trend.kwh_per_day_change} unit="kWh" testId={`energy-trend-${f.facility.code}`} />} testId={`energy-kpi-co2-${f.facility.code}`} tone="#34D399" />
        <Kpi label="Energy cost" value={usd(f.totals.cost_usd)} sub={`avg PUE ${f.totals.avg_pue}`} testId={`energy-kpi-cost-${f.facility.code}`} />
        <Kpi label="Next 30 days (forecast)" value={`${n0(f.trend.next_30d_kwh / 1000)} MWh`} sub={`≈ ${f.trend.next_30d_co2_tonnes} t CO₂e`} testId={`energy-kpi-forecast-${f.facility.code}`} />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Panel title="Daily energy · IT vs overhead · 14-day forecast" className="xl:col-span-8" testId={`energy-chart-${f.facility.code}`}>
          {!f.daily.length ? <Empty>No meter readings in this range.</Empty> : (
            <div style={{ height: 280 }}><ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart} margin={{ top: 6, right: 8, left: 4, bottom: 0 }}>
                <CartesianGrid stroke="#1E293B" vertical={false} />
                <XAxis dataKey="date" {...AXIS} minTickGap={18} />
                <YAxis yAxisId="kwh" {...AXIS} width={60} tickFormatter={(v: number) => `${Math.round(v / 1000)}k`} />
                <YAxis yAxisId="pue" orientation="right" {...AXIS} width={44} domain={["auto", "auto"]} />
                <Tooltip {...TT} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar yAxisId="kwh" dataKey="it" name="IT kWh" stackId="e" fill="#0891B2" isAnimationActive={false} />
                <Bar yAxisId="kwh" dataKey="overhead" name="Overhead kWh" stackId="e" fill="#F59E0B" fillOpacity={0.75} isAnimationActive={false} />
                <Area yAxisId="kwh" dataKey="forecast" name="Forecast kWh" stroke="#A78BFA" fill="#A78BFA" fillOpacity={0.12} strokeDasharray="5 4" isAnimationActive={false} />
                <Line yAxisId="pue" dataKey="pue" name="PUE" stroke="#F1F5F9" strokeWidth={1.4} dot={false} isAnimationActive={false} />
                <Line yAxisId="pue" dataKey="pue_forecast" name="PUE forecast" stroke="#F1F5F9" strokeDasharray="4 4" strokeWidth={1.2} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer></div>
          )}
        </Panel>
        <Panel title="Efficiency opportunity" className="xl:col-span-4" testId={`energy-savings-${f.facility.code}`}>
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-300"><Leaf className="size-4" /></span>
            <p className="text-sm leading-relaxed text-slate-300">
              If cooling and other overhead brought PUE down from <b className="font-mono">{f.totals.avg_pue}</b> to <b className="font-mono">1.3</b>, this period would have used
              <b className="font-mono text-emerald-300"> {n0(f.savings_at_pue_1_3.kwh)} kWh</b> less: about <b className="font-mono text-emerald-300">{f.savings_at_pue_1_3.co2_tonnes} t CO₂e</b> and
              <b className="font-mono text-emerald-300"> {usd(f.savings_at_pue_1_3.cost_usd)}</b>.
            </p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-md border border-line p-2.5"><div className="text-slate-500">Energy trend</div><Trend value={f.trend.kwh_per_day_change} unit="kWh" testId={`energy-kwh-trend-${f.facility.code}`} /></div>
            <div className="rounded-md border border-line p-2.5"><div className="text-slate-500">PUE trend</div><Trend value={f.trend.pue_per_day_change} unit="" testId={`energy-pue-trend-${f.facility.code}`} /></div>
          </div>
          <p className="mt-3 text-[11px] text-slate-500">Complete days only (today is still in progress). The forecast is a straight-line trend over those days.</p>
        </Panel>
      </div>
    </section>
  );
}

export default function Energy() {
  const [days, setDays] = useState("30");
  const { data, isError, isLoading } = useQuery({ queryKey: ["energy", days], queryFn: () => apiGet<EnergyOverview>(`/energy?days=${days}`), refetchInterval: 5 * 60_000 });
  const facs = !isError ? data?.facilities ?? [] : [];
  const total = facs.reduce((s, f) => s + f.totals.co2_tonnes, 0);
  return (
    <div className="space-y-7">
      <PageHeader title="Energy & Carbon" sub={<span className="flex items-center gap-2">Energy use, carbon and cost from the facility meters, with a 14-day forecast <SyntheticBadge /></span>}
        actions={
          <Select value={days} onValueChange={(v: string) => setDays(v)}>
            <SelectTrigger className="h-9 w-[170px]" data-testid="energy-range-select"><SelectValue>{(v) => RANGES[v as string]}</SelectValue></SelectTrigger>
            <SelectContent>{Object.entries(RANGES).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select>
        } />
      {facs.length > 1 && (
        <Panel title="Facility comparison" bodyClass="p-0" testId="energy-comparison">
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">
              {["Facility", "MWh", "Avg PUE", "t CO₂e", "Share of CO₂e", "Cost", "kWh per IT kWh"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
            <tbody>{facs.map((f) => (
              <tr key={f.facility.id} className="border-b border-line/60" data-testid={`energy-compare-row-${f.facility.code}`}>
                <td className="px-4 py-2 font-mono text-sky-300">{f.facility.code}</td><td className="px-4 py-2 font-mono">{n0(f.totals.total_kwh / 1000)}</td>
                <td className="px-4 py-2 font-mono">{f.totals.avg_pue}</td><td className="px-4 py-2 font-mono text-emerald-300">{f.totals.co2_tonnes}</td>
                <td className="px-4 py-2"><div className="flex items-center gap-2"><div className="h-1.5 w-28 rounded-full bg-line"><div className="h-full rounded-full bg-emerald-400" style={{ width: `${total ? (f.totals.co2_tonnes / total) * 100 : 0}%` }} /></div>
                  <span className="font-mono text-xs text-slate-400">{total ? Math.round((f.totals.co2_tonnes / total) * 100) : 0}%</span></div></td>
                <td className="px-4 py-2 font-mono">{usd(f.totals.cost_usd)}</td>
                <td className="px-4 py-2 font-mono text-slate-400">{(f.totals.total_kwh / Math.max(1, f.totals.it_kwh)).toFixed(2)}</td>
              </tr>
            ))}</tbody></table></div>
        </Panel>
      )}
      {isLoading && <Empty>Loading meter data…</Empty>}
      {isError && <Empty testId="energy-unavailable">Energy data is unavailable right now.</Empty>}
      {facs.map((f) => <FacilityBlock key={f.facility.id} f={f} />)}
    </div>
  );
}
