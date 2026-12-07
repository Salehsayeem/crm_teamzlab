import StatementView from "@/components/features/dues/statement-view";

/**
 * 02_AppFlow §2: /app/dues/[id] (doc cell says Owner/Admin; the frozen
 * backend serves viewers too — UI adds no client-side blocking beyond the
 * backend 403; doc tension flagged, not resolved). Statement + payment
 * entries (FR-601/602). P3.12.
 */
export default async function DuesStatementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StatementView id={id} />;
}
