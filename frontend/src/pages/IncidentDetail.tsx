import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ChevronRight, Mail, Pause, Play, RefreshCw, SkipForward, Sparkles, XCircle } from "lucide-react";
import { useMe, useMeta } from "@/components/FacilityContext";
import { Empty, PageHeader, Panel, Pill, StateBadge, StatusBadge, SyntheticBadge } from "@/components/ds";
import { MetricChart } from "@/components/charts";
import WorkOrderDialog, { type WoDefaults } from "@/components/WorkOrderDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiPost, apiPut, errorMessage } from "@/lib/api";
import { can, fmtAgo, fmtTime, usd } from "@/lib/format";
import type { AiExplanation, AiStatus, IncidentDetail as Detail, Recommendation, TimelineEvent, Vendor, VendorEmail } from "@/lib/types";
import { cn } from "@/lib/utils";

function useInvalidate() {
  const qc = useQueryClient();
  return () => ["incident", "timeline", "incidents", "notifications", "work-orders", "dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

function useAiStatus() {
  return useQuery({ queryKey: ["ai-status"], queryFn: () => apiGet<AiStatus>("/ai/status"), staleTime: 5 * 60_000 });
}

function Section({ label, text, testId }: { label: string; text: string; testId: string }) {
  if (!text) return null;
  return <div><div className="text-[11px] uppercase tracking-wider text-violet-300/80">{label}</div><p className="mt-1 text-sm leading-relaxed text-slate-200" data-testid={testId}>{text}</p></div>;
}

function AiExplanationPanel({ d }: { d: Detail }) {
  const inv = useInvalidate();
  const { data: ai } = useAiStatus();
  const ex = d.incident.ai_explanation;
  const gen = useMutation({
    mutationFn: () => apiPost<AiExplanation>(`/incidents/${d.incident.id}/ai-explanation`),
    onSuccess: () => { toast.success("AI explanation written"); inv(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  if (!d.incident.root_causes.length) return null;
  const outdated = !!ex && (ex.top_cause !== d.incident.root_causes[0]?.label);
  return (
    <Panel testId="ai-explanation-panel" className="border-violet-900/50 bg-gradient-to-br from-violet-950/25 to-panel"
      title={<span className="flex items-center gap-2"><Sparkles className="size-3.5 text-violet-300" /> AI explanation</span>}
      action={<Button size="sm" variant="outline" disabled={gen.isPending || ai?.enabled === false} onClick={() => gen.mutate()} data-testid="ai-explanation-generate-button">
        {gen.isPending ? <><RefreshCw className="size-3.5 animate-spin" /> Writing…</> : ex ? <><RefreshCw className="size-3.5" /> Rewrite</> : <><Sparkles className="size-3.5" /> Explain with AI</>}
      </Button>}>
      {!ex ? (
        <p className="text-sm text-slate-400" data-testid="ai-explanation-empty">
          {ai?.enabled === false ? "AI is not configured, so only the rule-based analysis is shown." :
            "Get a plain-language write-up of what happened, why the top cause fits the evidence, and what to watch next. The ranking and confidence stay rule-based."}
        </p>
      ) : (
        <div className="space-y-3">
          {outdated && <div className="rounded border border-amber-800/50 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-200" data-testid="ai-explanation-outdated">The analysis has changed since this was written. Rewrite it to match the new top cause.</div>}
          <Section label="What happened" text={ex.summary} testId="ai-explanation-summary" />
          <Section label="Why this cause" text={ex.why_top_cause} testId="ai-explanation-why" />
          <Section label="Other causes" text={ex.alternatives} testId="ai-explanation-alternatives" />
          <Section label="Watch next" text={ex.watch_next} testId="ai-explanation-watch" />
          <div className="font-mono text-[10px] text-slate-500" data-testid="ai-explanation-meta">Written by AI ({ex.model}) {fmtAgo(ex.generated_at)}{ex.by ? ` · requested by ${ex.by}` : ""} · check it against the evidence before acting</div>
        </div>
      )}
    </Panel>
  );
}

function RootCausePanel({ d }: { d: Detail }) {
  const [top, ...alts] = d.incident.root_causes;
  if (!top) return <Panel title="Root cause analysis"><Empty>Analysis pending.</Empty></Panel>;
  return (
    <Panel title="Explainable root cause" testId="root-cause-panel" action={<span className="text-[10px] uppercase tracking-wider text-slate-500">Rule-based</span>}>
      <div className="rounded-md border border-sky-900/60 bg-sky-950/20 p-4" data-testid="root-cause-top">
        <div className="flex items-start justify-between gap-3">
          <div><div className="text-[11px] uppercase tracking-wider text-sky-400">Most likely cause</div>
            <div className="mt-1 font-heading text-lg font-semibold">{top.label}</div></div>
          <div className="text-right"><div className="font-mono text-3xl font-semibold text-sky-300" data-testid="root-cause-confidence">{top.confidence}%</div><div className="text-[10px] uppercase text-slate-500">confidence</div></div>
        </div>
        <div className="mt-3 h-1.5 rounded-full bg-line"><div className="h-full rounded-full bg-sky-500 transition-[width] duration-500" style={{ width: `${top.confidence}%` }} /></div>
        <div className="mt-4 text-[11px] uppercase tracking-wider text-slate-500">Evidence · biggest moves from normal</div>
        <table className="mt-1 w-full text-xs" data-testid="root-cause-evidence">
          <tbody className="font-mono">
            {top.evidence.map((e) => (
              <tr key={e.equipment_id + e.metric} className="border-b border-line/50 last:border-0">
                <td className="py-1.5"><Link to={`/equipment/${e.equipment_id}`} className="text-sky-300">{e.tag}</Link></td>
                <td className="py-1.5 font-sans text-slate-400">{e.label}</td>
                <td className="py-1.5 text-right text-slate-500">{e.normal}{e.unit === "%" ? "%" : ""} →</td>
                <td className="py-1.5 text-right text-slate-100">{e.current} {e.unit}</td>
                <td className={cn("py-1.5 text-right", Math.abs(e.deviation_pct) > 15 ? "text-rose-300" : Math.abs(e.deviation_pct) > 5 ? "text-amber-300" : "text-slate-400")}>{e.deviation_pct > 0 ? "+" : ""}{e.deviation_pct}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!!alts.length && (
        <div className="mt-4 space-y-2" data-testid="root-cause-alternatives">
          <div className="text-[11px] uppercase tracking-wider text-slate-500">Other possible causes</div>
          {alts.map((c) => (
            <div key={c.key + c.equipment_id} className="flex items-center gap-3 text-sm">
              <span className="flex-1 text-slate-300">{c.label}</span>
              <div className="h-1 w-24 rounded-full bg-line"><div className="h-full rounded-full bg-slate-500" style={{ width: `${c.confidence}%` }} /></div>
              <span className="w-10 text-right font-mono text-xs text-slate-400">{c.confidence}%</span>
            </div>
          ))}
        </div>
      )}
      {d.incident.resolution && (
        <div className="mt-4 rounded-md border border-emerald-900/60 bg-emerald-950/20 p-3 text-sm" data-testid="resolution-summary">
          Resolved — root cause {d.incident.resolution.confirmed ? "confirmed" : "corrected"}: <b>{d.incident.resolution.actual_cause}</b>
          {d.incident.resolution.note && <div className="mt-1 text-xs text-slate-400">{d.incident.resolution.note}</div>}
        </div>
      )}
    </Panel>
  );
}

function Recommendations({ d, onCreateWo }: { d: Detail; onCreateWo: (r: Recommendation) => void }) {
  const { data: me } = useMe();
  const inv = useInvalidate();
  const [reject, setReject] = useState<Recommendation | null>(null);
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "reject"; reason?: string }) => apiPost(`/recommendations/${v.id}/decide`, v),
    onSuccess: (_r, v) => { toast.success(v.decision === "approve" ? "Recommendation approved" : "Recommendation rejected"); setReject(null); setReason(""); inv(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const resolved = d.incident.status === "resolved";
  return (
    <Panel title="Recommended actions" testId="recommendations-panel">
      <div className="space-y-2.5">
        {!d.recommendations.length && <Empty>No recommendations yet.</Empty>}
        {d.recommendations.map((r) => {
          const blocked = r.critical && !can.approveCritical(me?.role);
          return (
            <div key={r.id} className="rounded-md border border-line bg-panel-2/40 p-3" data-testid={`recommendation-${r.priority}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={r.priority === "P1" ? "critical" : r.priority === "P2" ? "warning" : "muted"}>{r.priority}</Pill>
                <span className="font-mono text-[11px] text-slate-500">{r.effort}</span>
                <span className="ml-auto"><StateBadge state={r.status} testId="recommendation-status" /></span>
              </div>
              <div className="mt-2 text-sm text-slate-100">{r.action}</div>
              {r.ai_note && <div className="mt-1.5 flex gap-1.5 text-xs text-violet-200/90" data-testid="recommendation-ai-note"><Sparkles className="mt-0.5 size-3 shrink-0 text-violet-300" />{r.ai_note}</div>}
              {r.decided_by && <div className="mt-1 text-xs text-slate-500">{r.status} by {r.decided_by} {fmtAgo(r.decided_at)}{r.reason ? ` — “${r.reason}”` : ""}</div>}
              {r.status === "pending" && !resolved && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button size="sm" disabled={blocked || decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "approve" })} data-testid="recommendation-approve-button"><CheckCircle2 className="size-3.5" /> Approve</Button>
                  <Button size="sm" variant="outline" disabled={blocked} onClick={() => setReject(r)} data-testid="recommendation-reject-button"><XCircle className="size-3.5" /> Reject</Button>
                  {blocked && <span className="text-xs text-amber-300">Critical — needs a Facility Manager or Administrator</span>}
                </div>
              )}
              {r.status === "approved" && !r.work_order_id && !resolved && (
                <Button size="sm" variant="secondary" className="mt-3" onClick={() => onCreateWo(r)} data-testid="recommendation-create-wo-button">Create work order <ChevronRight className="size-3.5" /></Button>
              )}
              {r.work_order_id && <div className="mt-2 text-xs text-emerald-300">Work order created ✓</div>}
            </div>
          );
        })}
      </div>
      <Dialog open={!!reject} onOpenChange={(o) => !o && setReject(null)}>
        <DialogContent className="border-line bg-panel-2" data-testid="reject-dialog">
          <DialogHeader><DialogTitle>Reject recommendation</DialogTitle></DialogHeader>
          <p className="text-sm text-slate-400">{reject?.action}</p>
          <div className="grid gap-1.5"><Label>Reason (required)</Label><Textarea value={reason} onChange={(e) => setReason(e.target.value)} data-testid="reject-reason-input" /></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReject(null)}>Cancel</Button>
            <Button variant="destructive" disabled={!reason.trim() || decide.isPending} onClick={() => reject && decide.mutate({ id: reject.id, decision: "reject", reason })} data-testid="reject-confirm-button">Reject</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

function EmailCard({ em, overdue }: { em: VendorEmail; overdue: boolean }) {
  const { data: me } = useMe();
  const inv = useInvalidate();
  const [subject, setSubject] = useState(em.subject);
  const [body, setBody] = useState(em.body);
  const [reply, setReply] = useState("");
  const dirty = subject !== em.subject || body !== em.body;
  const save = useMutation({ mutationFn: () => apiPut(`/emails/${em.id}`, { subject, body }), onSuccess: () => { toast.success("Draft saved"); inv(); }, onError: (e) => toast.error(errorMessage(e)) });
  const send = useMutation({
    mutationFn: async () => { if (dirty) await apiPut(`/emails/${em.id}`, { subject, body }); return apiPost<VendorEmail>(`/emails/${em.id}/send`); },
    onSuccess: () => { toast.success(`Email sent to ${em.vendor_name}`); inv(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const log = useMutation({ mutationFn: () => apiPost(`/emails/${em.id}/reply`, { note: reply }), onSuccess: () => { toast.success("Reply logged"); setReply(""); inv(); }, onError: (e) => toast.error(errorMessage(e)) });
  return (
    <div className="rounded-lg border border-line bg-panel p-4" data-testid={`vendor-email-${em.status}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Mail className="size-4 text-sky-400" /><span className="font-medium">{em.vendor_name}</span><span className="font-mono text-xs text-slate-500">{em.to}</span>
        {em.ai_written ? <span className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-violet-300" data-testid="vendor-email-ai-badge"><Sparkles className="size-3" /> AI draft · {em.ai_model}</span>
          : <span className="rounded bg-slate-700/50 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400" data-testid="vendor-email-template-badge">Template</span>}
        <span className="ml-auto flex items-center gap-2"><StateBadge state={em.status} testId="vendor-email-status" />
          {em.sla_due && em.status === "sent" && <Pill tone={overdue ? "critical" : "info"} testId="vendor-email-sla">{overdue ? "SLA overdue" : `SLA due ${fmtTime(em.sla_due)}`}</Pill>}</span>
      </div>
      {em.ai_note && em.status === "draft" && <div className="mb-3 rounded border border-amber-800/50 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-200" data-testid="vendor-email-ai-note">{em.ai_note}</div>}
      {em.status === "draft" ? (
        <div className="space-y-3">
          {em.ai_written && <div className="text-xs text-slate-400">Read the AI draft carefully and edit anything that's wrong. Nothing is sent until a manager or admin approves it.</div>}
          <div className="grid gap-1.5"><Label>Subject</Label><Input value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="email-subject-input" /></div>
          <div className="grid gap-1.5"><Label>Message</Label><Textarea rows={16} value={body} onChange={(e) => setBody(e.target.value)} className="font-mono text-xs leading-relaxed" data-testid="email-body-input" /></div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={!dirty || save.isPending} onClick={() => save.mutate()} data-testid="email-save-button">Save draft</Button>
            <Button disabled={!can.sendEmail(me?.role) || send.isPending} onClick={() => send.mutate()} data-testid="vendor-email-send-btn">{send.isPending ? "Sending…" : "Approve & send"}</Button>
            {!can.sendEmail(me?.role) && <span className="text-xs text-amber-300">A Facility Manager or Administrator approves and sends.</span>}
            <span className="text-xs text-slate-500">Sent as “DataSentience” · replies go to the sender's email</span>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="text-sm font-medium">{em.subject}</div>
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md border border-line bg-page p-3 font-mono text-xs text-slate-300">{em.body}</pre>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span>Sent {fmtTime(em.sent_at)}</span>
            {em.sent_by && <span>by {em.sent_by}</span>}
            {(em.provider_id ?? em.email_id) && (
              <span className="font-mono text-[11px] text-slate-400" data-testid="vendor-email-delivery-id">
                Delivery ID {em.provider_id ?? em.email_id}
              </span>
            )}
          </div>
          {em.replies.map((r) => <div key={r.ts} className="rounded-md border border-emerald-900/50 bg-emerald-950/20 p-2 text-sm" data-testid="vendor-reply-entry"><div className="text-xs text-slate-500">Reply logged by {r.logged_by} · {fmtTime(r.ts)}</div>{r.note}</div>)}
          <div className="flex gap-2">
            <Input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Log the vendor's reply (e.g. technician arriving 14:00)" data-testid="vendor-reply-input" />
            <Button disabled={!reply.trim() || log.isPending} onClick={() => log.mutate()} data-testid="vendor-reply-submit">Log reply</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function VendorTab({ d }: { d: Detail }) {
  const inv = useInvalidate();
  const { data: vendors = [] } = useQuery({ queryKey: ["vendors"], queryFn: () => apiGet<Vendor[]>("/vendors") });
  const vendorWo = d.work_orders.find((w) => w.assignee_type === "vendor");
  const [vendorId, setVendorId] = useState("");
  const { data: ai } = useAiStatus();
  const [useAi, setUseAi] = useState(true);
  const chosen = vendorId || vendorWo?.assignee_id || "";
  const approved = d.recommendations.some((r) => r.status === "approved");
  const draft = useMutation({
    mutationFn: () => apiPost<VendorEmail>(`/incidents/${d.incident.id}/emails`, { vendor_id: chosen, work_order_id: vendorWo?.assignee_id === chosen ? vendorWo.id : null, use_ai: useAi && ai?.enabled !== false }),
    onSuccess: (em) => { toast.success(em.ai_written ? "AI draft ready to review" : "Draft created from template"); inv(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="space-y-4">
      {d.incident.status !== "resolved" && (
        <Panel title="Contact a vendor" testId="vendor-contact-panel">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-[260px] gap-1.5"><Label>Vendor from directory</Label>
              <Select value={chosen} onValueChange={(v: string) => setVendorId(v)}>
                <SelectTrigger data-testid="vendor-select"><SelectValue>{(v) => vendors.find((x) => x.id === v)?.name ?? "Select vendor"}</SelectValue></SelectTrigger>
                <SelectContent>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name} · {v.email}</SelectItem>)}</SelectContent>
              </Select></div>
            {ai?.enabled !== false && (
              <label className="flex h-9 items-center gap-2 text-sm text-slate-300">
                <Checkbox checked={useAi} onCheckedChange={(v) => setUseAi(!!v)} data-testid="vendor-email-use-ai-checkbox" /> Write with AI
              </label>
            )}
            <Button disabled={!chosen || !approved || draft.isPending} onClick={() => draft.mutate()} data-testid="vendor-email-draft-button">{draft.isPending ? "Drafting…" : "Draft email"}</Button>
            {!approved && <span className="text-xs text-amber-300">Approve a recommendation first.</span>}
          </div>
        </Panel>
      )}
      {!d.emails.length && <Empty testId="vendor-emails-empty">No vendor emails yet.</Empty>}
      {d.emails.map((em) => <EmailCard key={em.id + em.status} em={em} overdue={d.sla_overdue} />)}
    </div>
  );
}

const KIND_COLOR: Record<string, string> = { detected: "bg-rose-500", alert_grouped: "bg-amber-500", incident_opened: "bg-rose-400", analysis: "bg-sky-500",
  recommendations: "bg-violet-500", decision: "bg-emerald-500", work_order: "bg-cyan-500", email_sent: "bg-blue-500", ai_explanation: "bg-violet-400", vendor_reply: "bg-emerald-400", resolved: "bg-emerald-500" };

function TimelineTab({ d }: { d: Detail }) {
  const { data: meta } = useMeta();
  const { data: events = [] } = useQuery({ queryKey: ["timeline", d.incident.id], queryFn: () => apiGet<TimelineEvent[]>(`/incidents/${d.incident.id}/timeline`), refetchInterval: 20_000 });
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setStep((s) => { if (s >= events.length - 1) { setPlaying(false); return s; } return s + 1; }), 1600);
    return () => clearInterval(t);
  }, [playing, events.length]);
  const cur = events[Math.min(step, events.length - 1)];
  const withData = useMemo(() => (cur?.data.equipment_id && cur.data.metric ? cur : [...events.slice(0, step + 1)].reverse().find((e) => e.data.equipment_id && e.data.metric)), [cur, events, step]);
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <Panel className="lg:col-span-5" title="Investigation replay" testId="timeline-panel"
        action={<div className="flex gap-1.5">
          <Button size="icon-sm" variant="outline" onClick={() => { if (step >= events.length - 1) setStep(0); setPlaying((p) => !p); }} data-testid="timeline-play-button">{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</Button>
          <Button size="icon-sm" variant="outline" onClick={() => setStep((s) => Math.min(events.length - 1, s + 1))} data-testid="timeline-next-button"><SkipForward className="size-3.5" /></Button>
        </div>}>
        <ol className="relative max-h-[560px] space-y-1 overflow-y-auto">
          {events.map((e, i) => (
            <li key={e.id}>
              <button onClick={() => { setPlaying(false); setStep(i); }} data-testid={`timeline-step-${i}`}
                className={cn("flex w-full gap-3 rounded-md px-2 py-2 text-left transition-colors", i === step ? "bg-sky-500/10 ring-1 ring-sky-700/60" : "hover:bg-panel-2", i > step && "opacity-45")}>
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", KIND_COLOR[e.kind] ?? "bg-slate-500")} />
                <span className="min-w-0"><span className="block text-sm text-slate-100">{e.title}</span>
                  <span className="block font-mono text-[10px] text-slate-500">{fmtTime(e.ts)} · {e.kind.replace(/_/g, " ")}</span></span>
              </button>
            </li>
          ))}
        </ol>
      </Panel>
      <Panel className="lg:col-span-7" title={`Step ${events.length ? step + 1 : 0} of ${events.length}`} testId="timeline-step-detail">
        {cur ? (
          <div className="space-y-4">
            <div><div className="font-heading text-lg font-semibold">{cur.title}</div><div className="mt-1 whitespace-pre-wrap text-sm text-slate-300">{cur.detail || "—"}</div></div>
            {withData?.data.equipment_id && withData.data.metric && (
              <div className="rounded-md border border-line p-3" data-testid="timeline-evidence-chart">
                <div className="mb-1 text-[11px] uppercase tracking-wider text-slate-500">Evidence chart · last 3 hours</div>
                <MetricChart key={withData.data.equipment_id + withData.data.metric} equipmentId={withData.data.equipment_id} metric={withData.data.metric}
                  label={meta?.metrics[withData.data.metric]?.label ?? withData.data.metric} unit={meta?.metrics[withData.data.metric]?.unit ?? ""} minutes={180} height={240} />
              </div>
            )}
          </div>
        ) : <Empty>No events yet.</Empty>}
      </Panel>
    </div>
  );
}

export default function IncidentDetail() {
  const { id = "" } = useParams();
  const { data: meta } = useMeta();
  const { data: me } = useMe();
  const inv = useInvalidate();
  const [wo, setWo] = useState<WoDefaults | null>(null);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [res, setRes] = useState({ confirmed: "yes", actual_cause: "", note: "" });
  const { data: d, isError } = useQuery({ queryKey: ["incident", id], queryFn: () => apiGet<Detail>(`/incidents/${id}`), refetchInterval: 15_000 });
  const status = useMutation({ mutationFn: (s: string) => apiPost(`/incidents/${id}/status`, { status: s }), onSuccess: inv, onError: (e) => toast.error(errorMessage(e)) });
  const resolve = useMutation({
    mutationFn: () => apiPost(`/incidents/${id}/resolve`, { confirmed: res.confirmed === "yes", actual_cause: res.actual_cause || null, note: res.note }),
    onSuccess: () => { toast.success("Incident resolved"); setResolveOpen(false); inv(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const woApprove = useMutation({
    mutationFn: (woId: string) => apiPost(`/work-orders/${woId}/approve`),
    onSuccess: () => { toast.success("Work order approved"); inv(); }, onError: (e) => toast.error(errorMessage(e)),
  });
  if (isError) return <Empty testId="incident-error">Incident not found or unavailable.</Empty>;
  if (!d) return <div className="font-mono text-sm text-slate-500">Loading incident<span className="animate-blink">_</span></div>;
  const inc = d.incident;
  const charts = Array.from(new Map(d.alerts.map((a) => [a.equipment_id + a.metric, a])).values()).slice(0, 4);
  return (
    <div className="space-y-6">
      <PageHeader title={`#${inc.number} · ${inc.title}`}
        sub={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={inc.severity} /><StateBadge state={inc.status} testId="incident-status" />
          {d.facility.code} · opened {fmtAgo(inc.created_at)} by {inc.opened_by === "auto" ? "detection" : inc.opened_by}
          {d.sla_overdue && <Pill tone="critical" testId="incident-sla-overdue">Vendor SLA overdue</Pill>}<SyntheticBadge /></span>}
        actions={inc.status !== "resolved" && <>
          {inc.status === "open" && <Button variant="outline" onClick={() => status.mutate("investigating")} data-testid="incident-investigate-button">Mark investigating</Button>}
          <Button onClick={() => setResolveOpen(true)} data-testid="incident-resolve-button">Resolve incident</Button>
        </>} />
      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview" data-testid="incident-tab-overview">Overview</TabsTrigger>
          <TabsTrigger value="work" data-testid="incident-tab-work">Work orders <span className="ml-1 font-mono text-xs text-slate-500">{d.work_orders.length}</span></TabsTrigger>
          <TabsTrigger value="vendor" data-testid="incident-tab-vendor">Vendor <span className="ml-1 font-mono text-xs text-slate-500">{d.emails.length}</span></TabsTrigger>
          <TabsTrigger value="timeline" data-testid="incident-tab-timeline">Timeline</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-4">
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <div className="space-y-5 xl:col-span-7">
              <AiExplanationPanel d={d} />
              <RootCausePanel d={d} />
              <Panel title="Readings" testId="incident-readings">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {charts.map((a) => <div key={a.id} className="rounded-md border border-line p-3"><div className="mb-1 font-mono text-xs text-sky-300">{a.equipment_tag}</div>
                    <MetricChart equipmentId={a.equipment_id} metric={a.metric} label={meta?.metrics[a.metric]?.label ?? a.metric} unit={meta?.metrics[a.metric]?.unit ?? ""} minutes={120} height={170} /></div>)}
                </div>
              </Panel>
            </div>
            <div className="space-y-5 xl:col-span-5">
              <Recommendations d={d} onCreateWo={(r) => setWo({ title: r.action, equipment_id: r.equipment_id, incident_id: inc.id, recommendation_id: r.id, priority: r.priority, assignee_type: r.assign_hint })} />
              <Panel title={`Grouped alerts (${d.alerts.length})`} testId="incident-alerts">
                <div className="max-h-72 space-y-2 overflow-y-auto">
                  {d.alerts.map((a) => <div key={a.id} className="rounded-md border border-line px-3 py-2"><div className="flex items-center gap-2"><StatusBadge status={a.severity} /><StateBadge state={a.status} /><span className="font-mono text-[11px] text-slate-500">{fmtAgo(a.created_at)}</span></div><div className="mt-1 text-xs text-slate-300">{a.message}</div></div>)}
                </div>
              </Panel>
            </div>
          </div>
        </TabsContent>
        <TabsContent value="work" className="mt-4 space-y-3">
          {inc.status !== "resolved" && <Button variant="outline" onClick={() => setWo({ equipment_id: inc.primary_equipment_id, incident_id: inc.id, title: `Investigate ${inc.title}` })} data-testid="incident-new-wo-button">New work order</Button>}
          {!d.work_orders.length && <Empty>No work orders yet. Approve a recommendation and turn it into one.</Empty>}
          {d.work_orders.map((w) => (
            <div key={w.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-panel px-4 py-3" data-testid={`incident-wo-${w.number}`}>
              <span className="font-mono text-slate-500">WO-{w.number}</span>
              <div className="min-w-0 flex-1"><div className="text-sm">{w.title}</div><div className="text-xs text-slate-500">{w.assignee_type} · {w.assignee_name} · {fmtTime(w.scheduled_for)} · est {usd(w.cost_estimate)}</div></div>
              <Pill tone={w.priority === "P1" ? "critical" : "muted"}>{w.priority}</Pill><StateBadge state={w.status} />
              {w.approval === "pending" && <Button size="xs" disabled={!can.approveCritical(me?.role)} onClick={() => woApprove.mutate(w.id)} data-testid="incident-wo-approve-button">Approve</Button>}
              <Link to="/work-orders" className="text-xs text-sky-400">Manage ↗</Link>
            </div>
          ))}
        </TabsContent>
        <TabsContent value="vendor" className="mt-4"><VendorTab d={d} /></TabsContent>
        <TabsContent value="timeline" className="mt-4"><TimelineTab d={d} /></TabsContent>
      </Tabs>
      {wo && <WorkOrderDialog key={JSON.stringify(wo)} open onClose={() => setWo(null)} defaults={wo} />}
      <Dialog open={resolveOpen} onOpenChange={setResolveOpen}>
        <DialogContent className="border-line bg-panel-2" data-testid="resolve-dialog">
          <DialogHeader><DialogTitle>Resolve incident #{inc.number}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="text-sm text-slate-400">Suggested root cause: <span className="text-slate-100">{inc.root_causes[0]?.label ?? "—"}</span></div>
            <div className="grid gap-1.5"><Label>Was this the actual cause?</Label>
              <Select value={res.confirmed} onValueChange={(v: string) => setRes((r) => ({ ...r, confirmed: v }))}>
                <SelectTrigger data-testid="resolve-confirm-select"><SelectValue>{(v) => (v === "yes" ? "Yes — confirm root cause" : "No — correct it")}</SelectValue></SelectTrigger>
                <SelectContent><SelectItem value="yes">Yes — confirm root cause</SelectItem><SelectItem value="no">No — correct it</SelectItem></SelectContent>
              </Select></div>
            {res.confirmed === "no" && <div className="grid gap-1.5"><Label>Actual cause</Label><Input value={res.actual_cause} onChange={(e) => setRes((r) => ({ ...r, actual_cause: e.target.value }))} data-testid="resolve-actual-cause-input" /></div>}
            <div className="grid gap-1.5"><Label>Resolution note</Label><Textarea value={res.note} onChange={(e) => setRes((r) => ({ ...r, note: e.target.value }))} data-testid="resolve-note-input" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveOpen(false)}>Cancel</Button>
            <Button disabled={resolve.isPending || (res.confirmed === "no" && !res.actual_cause.trim())} onClick={() => resolve.mutate()} data-testid="resolve-submit-button">Resolve</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
