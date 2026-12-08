import NotBuilt from "@/components/shell/not-built";
import RoleGate from "@/components/shell/role-gate";

/**
 * 02_AppFlow §2: /app/reports (Owner/Admin) — the funnel screen is P3.9+'s.
 * P3.17 fix round 1 (review I1): the client mirror gate (visibleNav is the ONE
 * nav mirror; the server stays the sole authority) so a deep link can no longer
 * bypass the nav mirror. NotBuilt stays the honest placeholder for the gated
 * roles.
 */
export default function ReportsPage() {
  return (
    <RoleGate navKey="reports" ask="admin">
      <NotBuilt screen="reports" />
    </RoleGate>
  );
}
