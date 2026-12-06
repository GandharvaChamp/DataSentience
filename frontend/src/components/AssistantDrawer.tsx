import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Bot, Send, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiStream, errorMessage } from "@/lib/api";
import type { AiStatus, AssistantEvent, KbCitation } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Msg { role: "user" | "bot"; text: string; sources?: string[]; answered?: boolean; ai?: boolean; citations?: KbCitation[]; streaming?: boolean }
const CHIPS = ["Current PUE for DC-A", "Highest-risk equipment", "Open alerts", "Explain incident #7", "Suggest maintenance for CRAC-04"];

export default function AssistantDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([
    { role: "bot", text: "Operations assistant. I answer from live (synthetic) data and your uploaded manuals only, and I say so when I don't know. Try a question below." },
  ]);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const { data: status } = useQuery({ queryKey: ["ai-status"], queryFn: () => apiGet<AiStatus>("/ai/status"), staleTime: 5 * 60_000 });

  const patchLast = (fn: (m: Msg) => Msg) => setMsgs((all) => [...all.slice(0, -1), fn(all[all.length - 1])]);
  const ask = useMutation({
    mutationFn: async (q: string) => {
      const history = msgs.slice(1).filter((m) => m.text).slice(-8).map((m) => ({ role: m.role === "user" ? "user" : "assistant", text: m.text.slice(0, 4000) }));
      setMsgs((m) => [...m, { role: "user", text: q }, { role: "bot", text: "", streaming: true }]);
      await apiStream<AssistantEvent>("/assistant/stream", { message: q, history }, (ev) => {
        if (ev.type === "delta") patchLast((m) => ({ ...m, text: m.text + ev.text }));
        else patchLast((m) => ({ ...m, streaming: false, sources: ev.sources, answered: ev.answered, ai: ev.ai, citations: ev.citations }));
      });
    },
    onError: (e) => patchLast((m) => (m.role === "bot" ? { ...m, text: m.text || errorMessage(e), answered: false, streaming: false } : m)),
  });
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs]);
  const submit = (q: string) => {
    if (!q.trim() || ask.isPending) return;
    setText("");
    ask.mutate(q.trim());
  };
  return (
    <aside data-testid="assistant-drawer"
      className={cn("fixed right-0 top-0 z-40 flex h-screen w-full max-w-[420px] flex-col border-l border-line bg-[#0D131F]/95 shadow-2xl backdrop-blur-xl transition-transform duration-300 ease-in-out",
        open ? "translate-x-0" : "translate-x-full")} aria-hidden={!open}>
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-sky-500/15 text-sky-400"><Bot className="size-4" /></span>
          <div>
            <div className="font-heading text-sm font-semibold">Operations Assistant</div>
            <div className="text-[10px] uppercase tracking-wider text-slate-500" data-testid="assistant-mode-label">
              {status?.enabled ? `AI · ${status.model} · grounded on live data` : "Rule-based"}
            </div>
          </div>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} data-testid="assistant-close-button"><X className="size-4" /></Button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" data-testid="assistant-messages">
        {msgs.map((m, i) => (
          <div key={i} className={cn("max-w-[92%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap", m.role === "user"
            ? "ml-auto bg-sky-600/90 text-white" : m.answered === false ? "border border-amber-800/50 bg-amber-950/30 text-amber-100" : "border border-line bg-panel text-slate-200")}
            data-testid={m.role === "bot" ? "assistant-bot-message" : "assistant-user-message"}>
            {m.text || (m.streaming && <span className="font-mono text-xs text-slate-500">reading live data<span className="animate-blink">_</span></span>)}
            {m.streaming && m.text && <span className="animate-blink text-sky-400">▍</span>}
            {m.role === "bot" && m.ai !== undefined && !m.streaming && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span data-testid="assistant-answer-source" className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide",
                  m.ai ? "bg-violet-500/15 text-violet-300" : "bg-slate-700/50 text-slate-400")}>
                  {m.ai ? <><Sparkles className="size-3" /> AI-written</> : "Rule-based"}
                </span>
                {m.sources?.map((s) => (
                  <Link key={s} to={s} onClick={onClose} className="rounded border border-line-2 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-line" data-testid="assistant-source-link">Open ↗</Link>
                ))}
                {m.ai && !!m.citations?.length && <Link to="/knowledge" onClick={onClose} className="rounded border border-line-2 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-line">Manuals ↗</Link>}
              </div>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="border-t border-line p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {CHIPS.map((c) => (
            <button key={c} onClick={() => submit(c)} data-testid="assistant-chip" disabled={ask.isPending}
              className="rounded-full border border-line-2 bg-panel px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-sky-600 hover:text-sky-200 disabled:opacity-50">{c}</button>
          ))}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about PUE, risk, incidents, manuals…" data-testid="assistant-input" />
          <Button type="submit" size="icon" disabled={ask.isPending} data-testid="assistant-send-button"><Send className="size-4" /></Button>
        </form>
      </div>
    </aside>
  );
}
