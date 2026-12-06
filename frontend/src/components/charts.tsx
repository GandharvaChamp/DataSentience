import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiGet } from "@/lib/api";
import { fmtClock, fmtTime } from "@/lib/format";
import type { Forecast, Reading, ThresholdRef } from "@/lib/types";

const AXIS = { stroke: "#475569", fontSize: 11, tickLine: false, axisLine: false } as const;
const TT = { contentStyle: { background: "#1A2234", border: "1px solid #334155", borderRadius: 6, fontSize: 12 }, labelStyle: { color: "#94A3B8" } };

export function SeriesChart({ data, lines, height = 220, testId, dated = false }: {
  data: Record<string, unknown>[]; lines: { key: string; color: string; name: string }[]; height?: number; testId?: string; dated?: boolean;
}) {
  const tick = (v: string) => (dated ? fmtTime(v).slice(0, 6) : fmtClock(v));
  return (
    <div data-testid={testId} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
          <defs>
            {lines.map((l) => (
              <linearGradient key={l.key} id={`g-${l.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={l.color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={l.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke="#1E293B" vertical={false} />
          <XAxis dataKey="ts" tickFormatter={tick} {...AXIS} minTickGap={40} />
          <YAxis {...AXIS} domain={["auto", "auto"]} width={52} />
          <Tooltip {...TT} labelFormatter={(l: string) => (dated ? fmtTime(l) : fmtClock(l))} />
          {lines.map((l) => (
            <Area key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={1.8} fill={`url(#g-${l.key})`} isAnimationActive={false} dot={false} />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** One metric of one equipment, with warning/critical lines and optional forecast continuation. */
export function MetricChart({ equipmentId, metric, label, unit, threshold, forecast, minutes = 60, height = 200, testId }: {
  equipmentId: string; metric: string; label: string; unit: string; threshold?: ThresholdRef; forecast?: Forecast;
  minutes?: number; height?: number; testId?: string;
}) {
  const { data = [] } = useQuery({
    queryKey: ["readings", equipmentId, minutes],
    queryFn: () => apiGet<Reading[]>(`/equipment/${equipmentId}/readings?minutes=${minutes}`),
    refetchInterval: 15_000,
  });
  const rows: Record<string, unknown>[] = data.map((r) => ({ ts: r.ts, value: r[metric] }));
  if (forecast?.points.length) rows.push(...forecast.points.map((p) => ({ ts: p.ts, forecast: p.value })));
  return (
    <div data-testid={testId}>
      <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
        <span className="font-medium text-slate-300">{label} <span className="text-slate-500">({unit})</span></span>
        {threshold && <span className="font-mono">warn {threshold.warning} · crit {threshold.critical}</span>}
      </div>
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid stroke="#1E293B" vertical={false} />
            <XAxis dataKey="ts" tickFormatter={(v: string) => fmtClock(v)} {...AXIS} minTickGap={40} />
            <YAxis {...AXIS} domain={["auto", "auto"]} width={52} />
            <Tooltip {...TT} labelFormatter={(l: string) => fmtClock(l)} />
            {threshold && <ReferenceLine y={threshold.warning} stroke="#F59E0B" strokeDasharray="4 4" />}
            {threshold && <ReferenceLine y={threshold.critical} stroke="#F43F5E" strokeDasharray="4 4" />}
            <Line type="monotone" dataKey="value" name={label} stroke="#06B6D4" strokeWidth={1.8} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="forecast" name="Forecast" stroke="#8B5CF6" strokeDasharray="5 4" strokeWidth={1.6} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
