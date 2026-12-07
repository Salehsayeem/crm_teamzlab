import { Suspense } from "react";
import DuesCreateView from "@/components/features/dues/dues-create-view";

/**
 * 02_AppFlow §3 Kanban item 4 destination: /app/dues/new?deal= (FR-601) —
 * P3.9's won-sheet links here; ?deal= is optional (standalone create).
 * Suspense wraps the client view because it reads URL search params (§6).
 * P3.12.
 */
export default function DuesNewPage() {
  return (
    <Suspense fallback={null}>
      <DuesCreateView />
    </Suspense>
  );
}