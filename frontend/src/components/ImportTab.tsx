import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, FileSpreadsheet, Upload } from "lucide-react";
import { Empty, Panel, Pill } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { apiGet, apiUpload, errorMessage } from "@/lib/api";
import { fmtTime } from "@/lib/format";
import type { EquipmentImportRow, ImportBatch, ImportResult, ImportRowBase, ReadingImportRow } from "@/lib/types";

const TEMPLATES = {
  equipment: "facility_code,tag,type,name,model,depends_on,vendor\nDC-A,CRAC-09,crac,CRAC unit 9,Liebert DS,,CoolTech HVAC\nDC-A,RACK-A20,rack,Rack A20,,CRAC-09;PDU-01,\n",
  readings: "timestamp,equipment_tag,metric,value\n2026-01-15T08:00:00Z,CRAC-01,supply_temp,17.8\n2026-01-15T08:00:00Z,CRAC-01,fan_rpm,1480\n",
};
const HELP = {
  equipment: "Creates new equipment, or updates name, model, dependencies and vendor when the tag already exists. Types: rack, server, crac, ups, pdu. Separate several dependencies with “;”.",
  readings: "Historical readings for existing equipment (ISO 8601 timestamps, UTC if no offset). They appear on each equipment page under Imported readings. They don't change live health or alerts.",
};

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rowLabel(kind: "equipment" | "readings", r: ImportRowBase) {
  if (kind === "equipment") { const e = r as EquipmentImportRow; return `${e.tag || "?"} · ${e.action}`; }
  const x = r as ReadingImportRow;
  return `${x.equipment_tag || "?"} · ${x.metric} · ${x.ts}`;
}

function ImportCard({ kind }: { kind: "equipment" | "readings" }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult<ImportRowBase> | null>(null);
  const run = useMutation({
    mutationFn: (dry: boolean) => {
      const form = new FormData();
      form.append("file", file!);
      form.append("dry_run", String(dry));
      return apiUpload<ImportResult<ImportRowBase>>(`/import/${kind}`, form);
    },
    onSuccess: (r) => {
      setResult(r);
      if (r.imported) {
        toast.success(`Imported: ${r.batch?.summary}`);
        ["import-batches", "equipment", "facility", "audit", "imported-readings"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pick = (f: File | null) => { setFile(f); setResult(null); };
  const title = kind === "equipment" ? "Equipment list" : "Historical readings";
  return (
    <Panel title={title} testId={`import-card-${kind}`}
      action={<Button size="sm" variant="ghost" onClick={() => download(`${kind}_template.csv`, TEMPLATES[kind])} data-testid={`import-${kind}-template-button`}><FileSpreadsheet className="size-3.5" /> Template</Button>}>
      <p className="text-xs leading-relaxed text-slate-400">{HELP[kind]}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => pick(e.target.files?.[0] ?? null)} data-testid={`import-${kind}-file-input`} />
        <Button variant="outline" size="sm" onClick={() => input.current?.click()} data-testid={`import-${kind}-choose-button`}><Upload className="size-3.5" /> Choose CSV</Button>
        <span className="truncate font-mono text-xs text-slate-400" data-testid={`import-${kind}-file-name`}>{file?.name ?? "No file chosen"}</span>
        <Button size="sm" className="ml-auto" disabled={!file || run.isPending} onClick={() => run.mutate(true)} data-testid={`import-${kind}-check-button`}>
          {run.isPending && run.variables ? "Checking…" : "Check file"}
        </Button>
      </div>
      {result && (
        <div className="mt-4 space-y-3" data-testid={`import-${kind}-result`}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Pill tone="ok">{result.valid} valid</Pill>
            <Pill tone={result.invalid ? "critical" : "muted"} testId={`import-${kind}-invalid-count`}>{result.invalid} with problems</Pill>
            {kind === "equipment" && <span className="text-xs text-slate-400">{result.creates} new · {result.updates} updates</span>}
            {kind === "readings" && result.range && <span className="text-xs text-slate-400">{result.equipment?.length} equipment · {fmtTime(result.range[0])} → {fmtTime(result.range[1])}</span>}
          </div>
          {!!result.errors.length && (
            <div className="max-h-56 overflow-y-auto rounded-md border border-rose-900/50" data-testid={`import-${kind}-errors`}>
              {result.errors.map((r) => (
                <div key={r.row} className="border-b border-rose-900/30 px-3 py-1.5 text-xs last:border-0">
                  <span className="font-mono text-rose-300">Row {r.row}</span> <span className="text-slate-400">{rowLabel(kind, r)}</span>
                  <div className="text-rose-200">{r.errors.join(" · ")}</div>
                </div>
              ))}
            </div>
          )}
          {result.imported ? (
            <div className="flex items-center gap-2 text-sm text-emerald-300" data-testid={`import-${kind}-done`}><CheckCircle2 className="size-4" /> {result.batch?.summary}</div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={!!result.invalid || !result.valid || run.isPending} onClick={() => run.mutate(false)} data-testid={`import-${kind}-confirm-button`}>
                {run.isPending && !run.variables ? "Importing…" : `Import ${result.valid} row${result.valid === 1 ? "" : "s"}`}
              </Button>
              {!!result.invalid && <span className="text-xs text-amber-300">Fix the rows above and check the file again. Nothing is imported while any row has a problem.</span>}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

export default function ImportTab() {
  const { data: batches = [] } = useQuery({ queryKey: ["import-batches"], queryFn: () => apiGet<ImportBatch[]>("/import/batches") });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <ImportCard kind="equipment" />
        <ImportCard kind="readings" />
      </div>
      <Panel title="Import history" bodyClass="p-0" testId="import-history">
        {!batches.length ? <div className="p-4"><Empty>No imports yet.</Empty></div> : (
          <table className="w-full text-sm"><tbody>
            {batches.map((b) => (
              <tr key={b.id} className="border-b border-line/60" data-testid="import-history-row">
                <td className="px-4 py-2 font-mono text-xs text-slate-400">{fmtTime(b.ts)}</td>
                <td className="px-4 py-2"><Pill tone="info">{b.kind}</Pill></td>
                <td className="px-4 py-2 font-mono text-xs">{b.filename}</td>
                <td className="px-4 py-2 text-xs text-slate-300">{b.summary}</td>
                <td className="px-4 py-2 text-xs text-slate-500">{b.by}</td>
              </tr>
            ))}
          </tbody></table>
        )}
      </Panel>
    </div>
  );
}
