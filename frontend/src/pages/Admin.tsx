import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Plus, Zap } from "lucide-react";
import { useFacility, useMeta } from "@/components/FacilityContext";
import ImportTab from "@/components/ImportTab";
import { Empty, PageHeader, Panel, StateBadge, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiPatch, apiPost, apiPut, errorMessage } from "@/lib/api";
import { fmtAgo, fmtTime } from "@/lib/format";
import type { AlertEmail, OnCall, AuditEntry, EqType, Equipment, Facility, Fault, Threshold, UsersResponse, Vendor } from "@/lib/types";

function UsersTab() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["users"], queryFn: () => apiGet<UsersResponse>("/users") });
  const setRole = useMutation({
    mutationFn: (v: { id: string; role: string }) => apiPatch(`/users/${v.id}/role`, { role: v.role }),
    onSuccess: () => { toast.success("Role updated"); qc.invalidateQueries({ queryKey: ["users"] }); qc.invalidateQueries({ queryKey: ["me"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const label = (v: string) => data?.roles.find((r) => r.value === v)?.label ?? v;
  return (
    <Panel bodyClass="p-0" testId="admin-users-table">
      <table className="w-full text-sm">
        <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line"><th className="px-4 py-2.5">Name</th><th className="px-4 py-2.5">Email</th><th className="px-4 py-2.5">Joined</th><th className="px-4 py-2.5">Role</th></tr></thead>
        <tbody>
          {data?.users.map((u) => (
            <tr key={u.user_id} className="border-b border-line/60" data-testid={`admin-user-row-${u.email}`}>
              <td className="px-4 py-2">{u.name || "—"}</td><td className="px-4 py-2 font-mono text-xs text-slate-300">{u.email}</td>
              <td className="px-4 py-2 text-xs text-slate-500">{fmtAgo(u.created_at)}</td>
              <td className="px-4 py-2">
                <Select value={u.role} onValueChange={(v: string) => setRole.mutate({ id: u.user_id, role: v })}>
                  <SelectTrigger className="h-8 w-[200px]" data-testid="admin-user-role-select"><SelectValue>{(v) => label(v as string)}</SelectValue></SelectTrigger>
                  <SelectContent>{data.roles.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
                </Select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 py-3 text-xs text-slate-500">New users sign up themselves and start as Operator. Vendors do not log in.</p>
    </Panel>
  );
}

type FacForm = { id?: string; code: string; name: string; location: string; lighting_kw: string; carbon: string; price: string };
const facForm = (f?: Facility): FacForm => ({ id: f?.id, code: f?.code ?? "", name: f?.name ?? "", location: f?.location ?? "",
  lighting_kw: String(f?.lighting_kw ?? 10), carbon: String(f?.carbon_kg_per_kwh ?? 0.4), price: String(f?.energy_price_usd ?? 0.12) });

function FacilitiesTab() {
  const qc = useQueryClient();
  const { facilities } = useFacility();
  const [edit, setEdit] = useState<FacForm | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const b = { code: edit!.code, name: edit!.name, location: edit!.location, lighting_kw: Number(edit!.lighting_kw) || 10,
        carbon_kg_per_kwh: Number(edit!.carbon), energy_price_usd: Number(edit!.price) };
      return edit!.id ? apiPut(`/facilities/${edit!.id}`, b) : apiPost("/facilities", b); },
    onSuccess: () => { toast.success("Facility saved"); setEdit(null); qc.invalidateQueries({ queryKey: ["facilities"] }); }, onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Panel title="Facilities" action={<Button size="sm" onClick={() => setEdit(facForm())} data-testid="admin-add-facility-button"><Plus className="size-3.5" /> Add</Button>}>
      <div className="space-y-2">
        {facilities.map((f: Facility) => (
          <div key={f.id} className="flex items-center gap-3 rounded-md border border-line px-3 py-2">
            <span className="font-mono text-sky-300">{f.code}</span><span className="flex-1">{f.name}<span className="ml-2 text-xs text-slate-500">{f.location}</span></span>
            <span className="font-mono text-[11px] text-slate-500" data-testid={`admin-facility-energy-${f.code}`}>{f.carbon_kg_per_kwh ?? 0.4} kg CO₂e/kWh · ${f.energy_price_usd ?? 0.12}/kWh</span>
            <Button size="icon-sm" variant="ghost" onClick={() => setEdit(facForm(f))} data-testid={`admin-edit-facility-${f.code}`}><Pencil className="size-3.5" /></Button>
          </div>
        ))}
      </div>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="border-line bg-panel-2" data-testid="facility-dialog">
          <DialogHeader><DialogTitle>{edit?.id ? "Edit facility" : "Add facility"}</DialogTitle></DialogHeader>
          {edit && <div className="grid gap-3">
            <div className="grid gap-1.5"><Label>Code</Label><Input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} data-testid="facility-code-input" /></div>
            <div className="grid gap-1.5"><Label>Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-testid="facility-name-input" /></div>
            <div className="grid gap-1.5"><Label>Location</Label><Input value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value })} data-testid="facility-location-input" /></div>
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5"><Label>Lighting (kW)</Label><Input type="number" step="0.5" min="0" value={edit.lighting_kw} onChange={(e) => setEdit({ ...edit, lighting_kw: e.target.value })} data-testid="facility-lighting-input" /></div>
              <div className="grid gap-1.5"><Label>Grid kg CO₂e/kWh</Label><Input type="number" step="0.01" min="0" max="2" value={edit.carbon} onChange={(e) => setEdit({ ...edit, carbon: e.target.value })} data-testid="facility-carbon-input" /></div>
              <div className="grid gap-1.5"><Label>Price USD/kWh</Label><Input type="number" step="0.01" min="0" max="5" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} data-testid="facility-price-input" /></div>
            </div>
            <p className="text-xs text-slate-500">The grid factor and price drive the CO₂e and cost figures on the Energy page and in reports.</p>
          </div>}
          <DialogFooter><Button disabled={!edit?.code || !edit?.name || save.isPending} onClick={() => save.mutate()} data-testid="facility-save-button">Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

type EqForm = { id?: string; facility_id: string; tag: string; type: EqType; name: string; depends_on: string[]; vendor_id: string; model: string };

function EquipmentTab() {
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const { facilityId, current } = useFacility();
  const { data: eqs = [] } = useQuery({ queryKey: ["equipment-list"], queryFn: () => apiGet<Equipment[]>("/equipment") });
  const { data: vendors = [] } = useQuery({ queryKey: ["vendors"], queryFn: () => apiGet<Vendor[]>("/vendors") });
  const [edit, setEdit] = useState<EqForm | null>(null);
  const local = eqs.filter((e) => e.facility_id === facilityId);
  const save = useMutation({
    mutationFn: () => { const { id, ...b } = edit!; const body = { ...b, vendor_id: b.vendor_id || null }; return id ? apiPut(`/equipment/${id}`, body) : apiPost("/equipment", body); },
    onSuccess: () => { toast.success("Equipment saved"); setEdit(null); qc.invalidateQueries({ queryKey: ["equipment-list"] }); qc.invalidateQueries({ queryKey: ["facility-overview"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const tagOf = (id: string) => eqs.find((e) => e.id === id)?.tag ?? "?";
  return (
    <Panel title={`Equipment registry · ${current?.code ?? ""}`} bodyClass="p-0"
      action={<Button size="sm" onClick={() => setEdit({ facility_id: facilityId, tag: "", type: "rack", name: "", depends_on: [], vendor_id: "", model: "" })} data-testid="admin-add-equipment-button"><Plus className="size-3.5" /> Add</Button>}>
      <div className="max-h-[520px] overflow-y-auto"><table className="w-full text-sm">
        <thead className="sticky top-0 bg-panel text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line"><th className="px-4 py-2.5">Tag</th><th className="px-4 py-2.5">Type</th><th className="px-4 py-2.5">Depends on</th><th className="px-4 py-2.5">Status</th><th /></tr></thead>
        <tbody>{local.map((e) => (
          <tr key={e.id} className="border-b border-line/60"><td className="px-4 py-2 font-mono text-sky-300">{e.tag}</td><td className="px-4 py-2 text-slate-400">{meta?.types[e.type]}</td>
            <td className="px-4 py-2 font-mono text-xs text-slate-400">{e.depends_on.map(tagOf).join(", ") || "—"}</td><td className="px-4 py-2"><StatusBadge status={e.status} /></td>
            <td className="px-4 py-2 text-right"><Button size="icon-sm" variant="ghost" onClick={() => setEdit({ id: e.id, facility_id: e.facility_id, tag: e.tag, type: e.type, name: e.name, depends_on: e.depends_on, vendor_id: e.vendor_id ?? "", model: e.model })} data-testid={`admin-edit-equipment-${e.tag}`}><Pencil className="size-3.5" /></Button></td></tr>
        ))}</tbody></table></div>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="border-line bg-panel-2 sm:max-w-lg" data-testid="equipment-dialog">
          <DialogHeader><DialogTitle>{edit?.id ? `Edit ${edit.tag}` : "Add equipment"}</DialogTitle></DialogHeader>
          {edit && <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5"><Label>Tag</Label><Input value={edit.tag} onChange={(e) => setEdit({ ...edit, tag: e.target.value.toUpperCase() })} data-testid="equipment-tag-input" /></div>
              <div className="grid gap-1.5"><Label>Type</Label>
                <Select value={edit.type} onValueChange={(v: string) => setEdit({ ...edit, type: v as EqType })}>
                  <SelectTrigger data-testid="equipment-type-select"><SelectValue>{(v) => meta?.types[v as EqType] ?? v}</SelectValue></SelectTrigger>
                  <SelectContent>{Object.entries(meta?.types ?? {}).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
                </Select></div>
            </div>
            <div className="grid gap-1.5"><Label>Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-testid="equipment-name-input" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5"><Label>Model</Label><Input value={edit.model} onChange={(e) => setEdit({ ...edit, model: e.target.value })} /></div>
              <div className="grid gap-1.5"><Label>Service vendor</Label>
                <Select value={edit.vendor_id} onValueChange={(v: string) => setEdit({ ...edit, vendor_id: v })}>
                  <SelectTrigger data-testid="equipment-vendor-select"><SelectValue>{(v) => vendors.find((x) => x.id === v)?.name ?? "None"}</SelectValue></SelectTrigger>
                  <SelectContent>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent>
                </Select></div>
            </div>
            <div className="grid gap-1.5"><Label>Depends on</Label>
              <div className="grid max-h-40 grid-cols-3 gap-1.5 overflow-y-auto rounded-md border border-line p-2">
                {local.filter((e) => e.id !== edit.id).map((e) => (
                  <label key={e.id} className="flex items-center gap-1.5 font-mono text-xs"><Checkbox checked={edit.depends_on.includes(e.id)} data-testid={`equipment-dep-${e.tag}`}
                    onCheckedChange={(c) => setEdit({ ...edit, depends_on: c ? [...edit.depends_on, e.id] : edit.depends_on.filter((x) => x !== e.id) })} />{e.tag}</label>
                ))}
              </div></div>
          </div>}
          <DialogFooter><Button disabled={!edit?.tag || !edit?.name || save.isPending} onClick={() => save.mutate()} data-testid="equipment-save-button">Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

function ThresholdRow({ t }: { t: Threshold }) {
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const [w, setW] = useState(String(t.warning));
  const [c, setC] = useState(String(t.critical));
  const save = useMutation({
    mutationFn: () => apiPut(`/thresholds/${t.id}`, { warning: Number(w), critical: Number(c) }),
    onSuccess: () => { toast.success("Threshold saved"); qc.invalidateQueries({ queryKey: ["thresholds"] }); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const dirty = w !== String(t.warning) || c !== String(t.critical);
  return (
    <tr className="border-b border-line/60" data-testid={`threshold-row-${t.equipment_type}-${t.metric}`}>
      <td className="px-4 py-2">{meta?.types[t.equipment_type]}</td><td className="px-4 py-2">{meta?.metrics[t.metric]?.label} <span className="text-slate-500">({meta?.metrics[t.metric]?.unit})</span></td>
      <td className="px-4 py-2 text-xs text-slate-400">{t.direction === "high" ? "alert above" : "alert below"}</td>
      <td className="px-4 py-2"><Input className="h-8 w-24 font-mono" value={w} onChange={(e) => setW(e.target.value)} data-testid="threshold-warning-input" /></td>
      <td className="px-4 py-2"><Input className="h-8 w-24 font-mono" value={c} onChange={(e) => setC(e.target.value)} data-testid="threshold-critical-input" /></td>
      <td className="px-4 py-2"><Button size="xs" disabled={!dirty || save.isPending} onClick={() => save.mutate()} data-testid="threshold-save-button">Save</Button></td>
    </tr>
  );
}

function ThresholdsTab() {
  const { data = [] } = useQuery({ queryKey: ["thresholds"], queryFn: () => apiGet<Threshold[]>("/thresholds") });
  return (
    <Panel bodyClass="p-0" testId="admin-thresholds-table">
      <table className="w-full text-sm">
        <thead className="text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["Equipment", "Metric", "Direction", "Warning", "Critical", ""].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
        <tbody>{data.map((t) => <ThresholdRow key={t.id + t.warning + t.critical} t={t} />)}</tbody>
      </table>
    </Panel>
  );
}

function AuditTab() {
  const { data = [] } = useQuery({ queryKey: ["audit"], queryFn: () => apiGet<AuditEntry[]>("/audit"), refetchInterval: 30_000 });
  return (
    <Panel bodyClass="p-0" testId="admin-audit-table">
      {!data.length ? <div className="p-4"><Empty>No audit entries yet.</Empty></div> : (
        <div className="max-h-[600px] overflow-y-auto"><table className="w-full text-sm">
          <thead className="sticky top-0 bg-panel text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["Time", "User", "Action", "Target", "Detail"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
          <tbody className="font-mono text-xs">{data.map((a) => (
            <tr key={a.id} className="border-b border-line/60"><td className="px-4 py-2 text-slate-400 whitespace-nowrap">{fmtTime(a.ts)}</td><td className="px-4 py-2 font-sans">{a.user_name}</td>
              <td className="px-4 py-2 text-sky-300">{a.action}</td><td className="px-4 py-2">{a.target}</td><td className="px-4 py-2 font-sans text-slate-400">{a.detail}</td></tr>
          ))}</tbody></table></div>)}
    </Panel>
  );
}

function DemoTab() {
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const { facilityId } = useFacility();
  const { data: eqs = [] } = useQuery({ queryKey: ["equipment-list"], queryFn: () => apiGet<Equipment[]>("/equipment") });
  const { data: faults = [] } = useQuery({ queryKey: ["faults"], queryFn: () => apiGet<Fault[]>("/demo/faults"), refetchInterval: 30_000 });
  const [eid, setEid] = useState("");
  const [kind, setKind] = useState("fan_degradation");
  const KIND_TYPE: Record<string, EqType> = { fan_degradation: "crac", humidity_spike: "crac", battery_wear: "ups", overheating: "server", pdu_overload: "pdu" };
  const options = eqs.filter((e) => e.facility_id === facilityId && e.type === KIND_TYPE[kind]);
  const inject = useMutation({ mutationFn: () => apiPost("/demo/faults", { equipment_id: eid, kind }), onSuccess: () => { toast.success("Fault injected — it ramps up over the next 25–120 minutes"); qc.invalidateQueries({ queryKey: ["faults"] }); }, onError: (e) => toast.error(errorMessage(e)) });
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Panel title="Inject a planned fault (synthetic)" testId="admin-demo-panel">
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label>Fault type</Label>
            <Select value={kind} onValueChange={(v: string) => { setKind(v); setEid(""); }}>
              <SelectTrigger data-testid="demo-fault-kind-select"><SelectValue>{(v) => meta?.fault_kinds[v as string] ?? v}</SelectValue></SelectTrigger>
              <SelectContent>{Object.entries(meta?.fault_kinds ?? {}).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="grid gap-1.5"><Label>Equipment</Label>
            <Select value={eid} onValueChange={(v: string) => setEid(v)}>
              <SelectTrigger data-testid="demo-fault-equipment-select"><SelectValue>{(v) => eqs.find((e) => e.id === v)?.tag ?? "Select"}</SelectValue></SelectTrigger>
              <SelectContent>{options.map((e) => <SelectItem key={e.id} value={e.id}>{e.tag}</SelectItem>)}</SelectContent>
            </Select></div>
          <Button disabled={!eid || inject.isPending} onClick={() => inject.mutate()} data-testid="demo-fault-inject-button"><Zap className="size-4" /> Inject fault</Button>
          <p className="text-xs text-slate-500">Resolving an incident stops the faults on its equipment. Use this to rehearse the full flow again.</p>
        </div>
      </Panel>
      <Panel title="Active demo faults">
        <div className="space-y-2">{!faults.length && <Empty>No active faults.</Empty>}
          {faults.map((f) => <div key={f.id} className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm"><span><span className="font-mono text-sky-300">{f.equipment_tag}</span> · {f.label}</span><span className="font-mono text-xs text-slate-500">since {fmtAgo(f.start)}</span></div>)}
        </div>
      </Panel>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { critical_incident: "Critical incident", critical_approval: "Approval waiting", sla_overdue: "SLA overdue" };

function OnCallTab() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["oncall"], queryFn: () => apiGet<OnCall>("/oncall") });
  const { data: log = [] } = useQuery({ queryKey: ["alert-emails"], queryFn: () => apiGet<AlertEmail[]>("/alert-emails"), refetchInterval: 30_000 });
  const [sel, setSel] = useState<string[] | null>(null);
  const chosen = sel ?? data?.user_ids ?? [];
  const save = useMutation({
    mutationFn: () => apiPut<{ user_ids: string[] }>("/oncall", { user_ids: chosen }),
    onSuccess: () => { toast.success("On-call list saved"); setSel(null); qc.invalidateQueries({ queryKey: ["oncall"] }); }, onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <Panel className="lg:col-span-5" title="On-call recipients" testId="admin-oncall-panel">
        <p className="mb-3 text-sm text-slate-400">These people get an email when a critical incident opens, a critical approval is waiting, or a vendor SLA is overdue. Only Facility Managers and Administrators can be on call.</p>
        <div className="space-y-2">
          {!data?.eligible.length && <Empty>No managers or admins yet.</Empty>}
          {data?.eligible.map((u) => (
            <label key={u.user_id} className="flex items-center gap-3 rounded-md border border-line px-3 py-2 text-sm" data-testid={`oncall-user-${u.email}`}>
              <Checkbox checked={chosen.includes(u.user_id)} onCheckedChange={(c) => setSel(c ? [...chosen, u.user_id] : chosen.filter((x) => x !== u.user_id))} />
              <span className="flex-1">{u.name}<span className="ml-2 font-mono text-xs text-slate-500">{u.email}</span></span>
              <span className="font-mono text-[11px] text-sky-300">{u.role}</span>
            </label>
          ))}
        </div>
        <Button className="mt-3" disabled={sel === null || save.isPending} onClick={() => save.mutate()} data-testid="oncall-save-button">Save on-call list</Button>
      </Panel>
      <Panel className="lg:col-span-7" title="Alert email log" bodyClass="p-0" testId="admin-alert-email-log">
        {!log.length ? <div className="p-4"><Empty>No alert emails yet.</Empty></div> : (
          <div className="max-h-[480px] overflow-y-auto"><table className="w-full text-sm">
            <thead className="sticky top-0 bg-panel text-left text-[11px] uppercase tracking-wider text-slate-500"><tr className="border-b border-line">{["Time", "Event", "Subject", "To", "Status"].map((h) => <th key={h} className="px-4 py-2.5">{h}</th>)}</tr></thead>
            <tbody>{log.map((m) => (
              <tr key={m.id} className="border-b border-line/60" data-testid="alert-email-row"><td className="px-4 py-2 font-mono text-xs text-slate-400 whitespace-nowrap">{fmtTime(m.ts)}</td>
                <td className="px-4 py-2 text-xs">{KIND_LABEL[m.kind]}</td><td className="px-4 py-2 text-xs">{m.subject}</td>
                <td className="px-4 py-2 font-mono text-[11px] text-slate-400">{m.recipients.join(", ") || "nobody on call"}</td>
                <td className="px-4 py-2"><StateBadge state={m.status} />{m.error && <div className="text-[10px] text-rose-300">{m.error}</div>}</td></tr>
            ))}</tbody></table></div>)}
      </Panel>
    </div>
  );
}

export default function Admin() {
  return (
    <div className="space-y-6">
      <PageHeader title="Administration" sub="Users and roles, facilities, equipment and dependencies, alert thresholds, CSV import, audit log and demo controls." />
      <Tabs defaultValue="users">
        <TabsList className="flex-wrap">
          {[["users", "Users & roles"], ["facilities", "Facilities"], ["equipment", "Equipment"], ["thresholds", "Thresholds"], ["oncall", "On-call"], ["import", "Import CSV"], ["audit", "Audit log"], ["demo", "Demo data"]].map(([v, l]) => (
            <TabsTrigger key={v} value={v} data-testid={`admin-tab-${v}`}>{l}</TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="users" className="mt-4"><UsersTab /></TabsContent>
        <TabsContent value="facilities" className="mt-4"><FacilitiesTab /></TabsContent>
        <TabsContent value="equipment" className="mt-4"><EquipmentTab /></TabsContent>
        <TabsContent value="thresholds" className="mt-4"><ThresholdsTab /></TabsContent>
        <TabsContent value="oncall" className="mt-4"><OnCallTab /></TabsContent>
        <TabsContent value="import" className="mt-4"><ImportTab /></TabsContent>
        <TabsContent value="audit" className="mt-4"><AuditTab /></TabsContent>
        <TabsContent value="demo" className="mt-4"><DemoTab /></TabsContent>
      </Tabs>
    </div>
  );
}
