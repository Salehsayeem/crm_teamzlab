import DashboardView from "@/components/features/dashboard/dashboard-view";

/**
 * 02_AppFlow §2 has no dashboard row; DT-03 ruling (2026-12-07): P3.11 IS the
 * shell index — FR-801's home renders at /app, which otherwise 404s. The
 * default-landing split (who lands here vs /app/today) stays untouched:
 * lib/auth-landing.ts is not this task's surface.
 */
export default function DashboardPage() {
  return <DashboardView />;
}
