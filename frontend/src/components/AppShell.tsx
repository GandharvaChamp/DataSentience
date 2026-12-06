import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth, UserButton } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { Activity, BarChart3, BookOpen, Bot, Building2, CalendarDays, FlaskConical, LayoutDashboard, Leaf, Menu, Settings, Siren, Truck, Wrench } from "lucide-react";
import AssistantDrawer from "@/components/AssistantDrawer";
import { FacilityProvider, useFacility, useMe } from "@/components/FacilityContext";
import NotificationBell from "@/components/NotificationBell";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { setTokenGetter } from "@/lib/api";
import { can } from "@/lib/format";
import type { Role } from "@/lib/types";
import { cn } from "@/lib/utils";

const NAV: { to: string; label: string; icon: typeof Activity; show: (r?: Role) => boolean }[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, show: can.dashboard },
  { to: "/facility", label: "Facility", icon: Building2, show: can.dashboard },
  { to: "/incidents", label: "Incidents & Alerts", icon: Siren, show: can.dashboard },
  { to: "/work-orders", label: "Work Orders", icon: Wrench, show: () => true },
  { to: "/maintenance", label: "Maintenance", icon: CalendarDays, show: () => true },
  { to: "/vendors", label: "Vendors", icon: Truck, show: can.dashboard },
  { to: "/knowledge", label: "Manuals & SOPs", icon: BookOpen, show: can.dashboard },
  { to: "/energy", label: "Energy & Carbon", icon: Leaf, show: can.reports },
  { to: "/what-if", label: "What-If Simulator", icon: FlaskConical, show: can.reports },
  { to: "/reports", label: "Reports", icon: BarChart3, show: can.reports },
  { to: "/admin", label: "Admin", icon: Settings, show: can.admin },
];

function FacilitySwitcher() {
  const { facilityId, setFacilityId, facilities } = useFacility();
  const label = (v: string) => facilities.find((f) => f.id === v)?.name ?? "Select facility";
  return (
    <Select value={facilityId} onValueChange={(v: string) => setFacilityId(v)}>
      <SelectTrigger data-testid="facility-switcher" className="h-9 w-[220px] border-line bg-panel">
        <SelectValue>{(v) => label(v as string)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {facilities.map((f) => (
          <SelectItem key={f.id} value={f.id} data-testid={`facility-option-${f.code}`}>{f.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Shell() {
  const { data: me } = useMe();
  const [chat, setChat] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  return (
    <div className="flex min-h-screen bg-page text-slate-100">
      <aside className={cn("fixed inset-y-0 left-0 z-30 flex w-60 flex-col border-r border-line bg-[#080C13] transition-transform duration-200 lg:static lg:translate-x-0",
        mobileNav ? "translate-x-0" : "-translate-x-full")} data-testid="sidebar">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <div className="flex size-8 items-center justify-center rounded-md bg-gradient-to-br from-sky-500 to-cyan-400 shadow-[0_0_16px_rgba(14,165,233,0.4)]">
            <Activity className="size-4 text-white" />
          </div>
          <div>
            <div className="font-heading text-[15px] font-extrabold tracking-tight">DataSentience</div>
            <div className="font-mono text-[9px] uppercase tracking-[0.2em] text-slate-500">Ops Control</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {NAV.filter((n) => n.show(me?.role)).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"} onClick={() => setMobileNav(false)} data-testid={`nav-${n.label.split(" ")[0].toLowerCase()}`}
              className={({ isActive }) => cn("flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors duration-150",
                isActive ? "bg-sky-500/10 text-sky-300 shadow-[inset_2px_0_0_#0EA5E9]" : "text-slate-400 hover:bg-panel hover:text-slate-100")}>
              <n.icon className="size-4" />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="m-3 rounded-md border border-line bg-panel px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-slate-500">Signed in as</div>
          <div className="truncate text-sm font-medium" data-testid="current-user-name">{me?.name || me?.email || "…"}</div>
          <div className="font-mono text-[11px] text-sky-300" data-testid="current-user-role">{me?.role_label ?? ""}</div>
        </div>
      </aside>
      {mobileNav && <div className="fixed inset-0 z-20 bg-black/50 lg:hidden" onClick={() => setMobileNav(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-line bg-page/85 px-4 backdrop-blur-xl lg:px-8">
          <button className="lg:hidden" onClick={() => setMobileNav(true)} data-testid="mobile-nav-toggle"><Menu className="size-5" /></button>
          {can.dashboard(me?.role) && <FacilitySwitcher />}
          <div className="ml-auto flex items-center gap-2.5">
            <span className="hidden items-center gap-1.5 font-mono text-[11px] text-emerald-400 md:flex">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" /> LIVE · SIMULATED
            </span>
            {can.dashboard(me?.role) && (
              <button onClick={() => setChat((c) => !c)} data-testid="chat-drawer-trigger"
                className="inline-flex h-9 items-center gap-2 rounded-md border border-line bg-panel px-3 text-sm text-slate-300 transition-colors hover:border-sky-600 hover:text-sky-200">
                <Bot className="size-4" /> <span className="hidden sm:inline">Assistant</span>
              </button>
            )}
            <NotificationBell />
            <div data-testid="user-menu"><UserButton /></div>
          </div>
        </header>
        <main className="flex-1 p-4 sm:p-6 lg:p-8 animate-in fade-in duration-200">
          <Outlet />
        </main>
      </div>
      {can.dashboard(me?.role) && <AssistantDrawer open={chat} onClose={() => setChat(false)} />}
    </div>
  );
}

export default function AppShell() {
  const { getToken, userId } = useAuth();
  const qc = useQueryClient();
  setTokenGetter(() => getToken()); // registered before any child query fires
  const prev = useRef(userId);
  useEffect(() => {
    if (prev.current && prev.current !== userId) qc.clear(); // never leak one account's cache into the next
    prev.current = userId;
  }, [userId, qc]);
  return (
    <FacilityProvider>
      <Shell />
    </FacilityProvider>
  );
}
