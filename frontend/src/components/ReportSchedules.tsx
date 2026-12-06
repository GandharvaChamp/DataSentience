import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { Empty, Panel, Pill, StateBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiDelete, apiGet, apiPost, apiPut, errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import type { ReportKind, ReportRun, ReportSchedule, ScheduleInput, ScheduleList } from "@/lib/types";

const KIND_LABELS: Record<ReportKind, string> = { incidents: "Incident summary", work_orders: "Work-order history", pue: "PUE trend", energy: "Energy & carbon" };
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const FREQ: Record<string, string> = { daily: "Daily", weekly: "Weekly" };
const BLANK: ScheduleInput = { name: "Weekly operations summary", kinds: ["incidents", "work_orders", "energy"], frequency: "weekly", weekday: 0, hour: 7, recipient_ids: [], active: true };

export default function ReportSchedules() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["report-schedules"], queryFn: () => apiGet<ScheduleList>("/report-schedules") });
  const { data: runs = [] } = useQuery({ queryKey: ["report-runs"], queryFn: () => apiGet<ReportRun[]>("/report-runs") });
  const [edit, setEdit] = useState<(ScheduleInput & { id?: string }) | null>(null);
  const refresh = () => ["report-schedules", "report-runs", "audit"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const save = useMutation({
    mutationFn: () => { const { id, ...b } = edit!; return id ? apiPut<ReportSchedule>(`/report-schedules/${id}`, b) : apiPost<ReportSchedule>("/report-schedules", b); },
    onSuccess: () => { toast.success("Schedule saved"); setEdit(null); refresh(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({ mutationFn: (id: string) => apiDelete(`/report-schedules/${id}`), onSuccess: () => { toast.success("Schedule removed"); refresh(); }, onError: (e) => toast.error(errorMessage(e)) });
  const sendNow = useMutation({
    mutationFn: (id: string) => apiPost<ReportRun>(`/report-schedules/${id}/send-now`),
    onSuccess: (r) => { if (r.status === "sent") toast.success(`Report emailed to ${r.recipients.length} recipient(s)`); else toast.error(r.error || `Not sent (${r.status})`); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const people = data?.eligible ?? [];
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <div className="space-y-4">
      <Panel title="Scheduled report emails" testId="report-schedules-panel"
        action={<Button size="sm" onClick={() => setEdit({ ...BLANK })} data-testid="schedule-add-button"><Plus className="size-3.5" /> New schedule</Button>}>
        <p className="mb-3 text-xs text-slate-400">Each email has the headline numbers for the period and a link to download the full PDF here. Times are UTC.</p>
        {!data?.schedules.length ? <Empty testId="schedules-empty">No schedules yet.</Empty> : (
          <div className="space-y-2">
            {data.schedules.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-3 rounded-md border border-line px-3 py-2.5" data-testid="schedule-row">
                <CalendarClock className="size-4 text-sky-400" />
                <div className="min-w-[220px] flex-1">
                  <div className="text-sm font-medium" data-testid="schedule-name">{s.name}</div>
                  <div className="text-xs text-slate-400">{s.description} · {s.kinds.map((k) => KIND_LABELS[k]).join(", ")}</div>
                  <div className="text-[11px] text-slate-500">To {s.recipient_ids.map((id) => people.find((p) => p.user_id === id)?.name ?? "removed user").join(", ")}
                    {s.next_run_at && <> · next {fmtTime(s.next_run_at)}</>}{s.last_run_at && <> · last {fmtTime(s.last_run_at)} ({s.last_status})</>}</div>
                </div>
                {!s.active && <Pill tone="muted" testId="schedule-paused">Paused</Pill>}
                <Button size="sm" variant="outline" disabled={sendNow.isPending} onClick={() => sendNow.mutate(s.id)} data-testid="schedule-send-now-button"><Send className="size-3.5" /> Send now</Button>
                <Button size="icon-sm" variant="ghost" onClick={() => setEdit({ id: s.id, name: s.name, kinds: s.kinds, frequency: s.frequency, weekday: s.weekday, hour: s.hour, recipient_ids: s.recipient_ids, active: s.active })} data-testid="schedule-edit-button"><Pencil className="size-3.5" /></Button>
                <Button size="icon-sm" variant="ghost" onClick={() => remove.mutate(s.id)} data-testid="schedule-delete-button"><Trash2 className="size-3.5 text-rose-300" /></Button>
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Recent report emails" bodyClass="p-0" testId="report-runs-panel">
        {!runs.length ? <div className="p-4"><Empty>No report emails yet.</Empty></div> : (
          <table className="w-full text-sm"><tbody>{runs.map((r) => (
            <tr key={r.id} className="border-b border-line/60" data-testid="report-run-row">
              <td className="px-4 py-2 font-mono text-xs text-slate-400">{fmtTime(r.ts)}</td><td className="px-4 py-2">{r.schedule_name}</td>
              <td className="px-4 py-2 text-xs text-slate-500">{r.trigger === "manual" ? "Sent now" : "Scheduled"}</td>
              <td className="px-4 py-2 font-mono text-[11px] text-slate-400">{r.recipients.join(", ")}</td>
              <td className="px-4 py-2"><StateBadge state={r.status} testId="report-run-status" />{r.error && <div className="text-[11px] text-rose-300">{r.error}</div>}</td>
            </tr>))}</tbody></table>
        )}
      </Panel>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="border-line bg-panel-2 sm:max-w-lg" data-testid="schedule-dialog">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit schedule" : "New report schedule"}</DialogTitle></DialogHeader>
          {edit && <div className="grid gap-4">
            <div className="grid gap-1.5"><Label>Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-testid="schedule-name-input" /></div>
            <div className="grid gap-1.5"><Label>Reports to include</Label>
              <div className="grid grid-cols-2 gap-2">{(Object.keys(KIND_LABELS) as ReportKind[]).map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm"><Checkbox checked={edit.kinds.includes(k)} onCheckedChange={() => setEdit({ ...edit, kinds: toggle(edit.kinds, k) })} data-testid={`schedule-kind-${k}`} />{KIND_LABELS[k]}</label>
              ))}</div></div>
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5"><Label>How often</Label>
                <Select value={edit.frequency} onValueChange={(v: string) => setEdit({ ...edit, frequency: v as "daily" | "weekly" })}>
                  <SelectTrigger data-testid="schedule-frequency-select"><SelectValue>{(v) => FREQ[v as string]}</SelectValue></SelectTrigger>
                  <SelectContent>{Object.entries(FREQ).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="grid gap-1.5"><Label>Day</Label>
                <Select value={String(edit.weekday)} onValueChange={(v: string) => setEdit({ ...edit, weekday: Number(v) })} disabled={edit.frequency === "daily"}>
                  <SelectTrigger data-testid="schedule-weekday-select"><SelectValue>{(v) => (edit.frequency === "daily" ? "Every day" : DAYS[Number(v)])}</SelectValue></SelectTrigger>
                  <SelectContent>{DAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="grid gap-1.5"><Label>Time (UTC)</Label>
                <Select value={String(edit.hour)} onValueChange={(v: string) => setEdit({ ...edit, hour: Number(v) })}>
                  <SelectTrigger data-testid="schedule-hour-select"><SelectValue>{(v) => `${String(v).padStart(2, "0")}:00`}</SelectValue></SelectTrigger>
                  <SelectContent>{HOURS.map((h) => <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}:00</SelectItem>)}</SelectContent>
                </Select></div>
            </div>
            <div className="grid gap-1.5"><Label>Recipients (Facility Managers and Administrators)</Label>
              <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-line p-2.5">
                {!people.length && <div className="text-xs text-slate-500">No managers or admins yet.</div>}
                {people.map((p) => (
                  <label key={p.user_id} className="flex items-center gap-2 text-sm"><Checkbox checked={edit.recipient_ids.includes(p.user_id)} onCheckedChange={() => setEdit({ ...edit, recipient_ids: toggle(edit.recipient_ids, p.user_id) })} data-testid={`schedule-recipient-${p.email}`} />
                    {p.name}<span className="font-mono text-[11px] text-slate-500">{p.email}</span></label>
                ))}
              </div></div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={edit.active} onCheckedChange={(v) => setEdit({ ...edit, active: !!v })} data-testid="schedule-active-checkbox" /> Active</label>
          </div>}
          <DialogFooter><Button disabled={!edit?.name.trim() || !edit?.kinds.length || !edit?.recipient_ids.length || save.isPending} onClick={() => save.mutate()} data-testid="schedule-save-button">Save schedule</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
