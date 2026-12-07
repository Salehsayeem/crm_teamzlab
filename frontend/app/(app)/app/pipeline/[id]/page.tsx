import { Suspense } from "react";
import KanbanScreen from "@/components/features/kanban/kanban-screen";

/**
 * 02_AppFlow S2: /app/pipeline/[id] (all roles) - Kanban (drag) <-> list
 * toggle; filters + saved views. Suspense wraps the client view because it
 * reads URL search params (back-preserves-filters, S6). P3.9.
 */
export default async function PipelineBoardPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={null}>
      <KanbanScreen pipelineId={id} />
    </Suspense>
  );
}
