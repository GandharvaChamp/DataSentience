import { Navigate, Route, Routes } from "react-router-dom";
import { Show } from "@clerk/react";
import ClerkAuthProvider from "@/components/auth/ClerkAuthProvider";
import AppShell from "@/components/AppShell";
import { useMe } from "@/components/FacilityContext";
import { Empty } from "@/components/ds";
import { Toaster } from "@/components/ui/sonner";
import { can } from "@/lib/format";
import type { Role } from "@/lib/types";
import Admin from "@/pages/Admin";
import { SignInPage, SignUpPage } from "@/pages/AuthPages";
import Dashboard from "@/pages/Dashboard";
import EnergyPage from "@/pages/Energy";
import EquipmentPage from "@/pages/Equipment";
import FacilityPage from "@/pages/Facility";
import IncidentDetail from "@/pages/IncidentDetail";
import Incidents from "@/pages/Incidents";
import Knowledge from "@/pages/Knowledge";
import Maintenance from "@/pages/Maintenance";
import Reports from "@/pages/Reports";
import Vendors from "@/pages/Vendors";
import WhatIf from "@/pages/WhatIf";
import WorkOrders from "@/pages/WorkOrders";

function Gate({ allow, children }: { allow: (r?: Role) => boolean; children: React.ReactNode }) {
  const { data: me, isLoading } = useMe();
  if (isLoading || !me) return null;
  return allow(me.role) ? <>{children}</> : <Empty testId="not-allowed">Your role ({me.role_label}) doesn't have access to this page.</Empty>;
}

function Protected() {
  return (
    <>
      <Show when="signed-in"><AppShell /></Show>
      <Show when="signed-out"><Navigate to="/sign-in" replace /></Show>
    </>
  );
}

export default function App() {
  return (
    <ClerkAuthProvider>
      <Routes>
        <Route path="/sign-in/*" element={<SignInPage />} />
        <Route path="/sign-up/*" element={<SignUpPage />} />
        <Route element={<Protected />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/facility" element={<Gate allow={can.dashboard}><FacilityPage /></Gate>} />
          <Route path="/equipment/:id" element={<EquipmentPage />} />
          <Route path="/incidents" element={<Gate allow={can.dashboard}><Incidents /></Gate>} />
          <Route path="/incidents/:id" element={<Gate allow={can.dashboard}><IncidentDetail /></Gate>} />
          <Route path="/work-orders" element={<WorkOrders />} />
          <Route path="/maintenance" element={<Maintenance />} />
          <Route path="/vendors" element={<Gate allow={can.dashboard}><Vendors /></Gate>} />
          <Route path="/knowledge" element={<Gate allow={can.dashboard}><Knowledge /></Gate>} />
          <Route path="/energy" element={<Gate allow={can.dashboard}><EnergyPage /></Gate>} />
          <Route path="/what-if" element={<Gate allow={can.reports}><WhatIf /></Gate>} />
          <Route path="/reports" element={<Gate allow={can.reports}><Reports /></Gate>} />
          <Route path="/admin" element={<Gate allow={can.admin}><Admin /></Gate>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <Toaster richColors />
    </ClerkAuthProvider>
  );
}
