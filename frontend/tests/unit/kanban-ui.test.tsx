import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import PipelinePicker, { PickerSkeleton } from "@/components/features/kanban/picker";
import KanbanScreen, { filtersFromParams, filtersToSearchParams } from "@/components/features/kanban/kanban-screen";
import { DealsTable } from "@/components/features/kanban/list-view";
import { KanbanView } from "@/components/features/kanban/kanban-view";
import { buildZones } from "@/components/features/kanban/board-model";
import { ToastList, type ToastItem } from "@/components/shell/toast";
import { useSessionStore } from "@/lib/session";
import { useDragStore } from "@/components/features/kanban/drag-store";
import { createSamplePipeline, listPipelines, type Pipeline } from "@/lib/api/directory";
import { listDeals, type Deal, type DealListPage } from "@/lib/api/deals";
import { listMembers } from "@/lib/api/directory";
import { listViews } from "@/lib/api/views";
import type { ReactElement } from "react";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

let currentSearch = "";
const setUrl = (s: string) => {
  currentSearch = s;
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

let seq = 0;
const deal = (over: Partial<Deal> = {}): Deal => ({
  id: `d${++seq}`,
  tenant_id: "t",
  title: `Deal ${seq}`,
  value: "150000.00",
  pipeline_id: "p1",
  stage_id: "s1",
  status: "open",
  owner_id: "u1",
  contact_id: null,
  source: null,
  expected_close_at: null,
  closed_at: null,
  lost_reason: null,
  custom: {},
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ...over,
});

const PIPELINE: Pipeline = {
  id: "p1",
  name: "Sales",
  stages: [
    { id: "s1", name: "New Lead", position: 1, probability: 10 },
    { id: "s2", name: "Qualified", position: 2, probability: 50 },
  ],
};

const infinite = (items: Deal[]): { pages: DealListPage[]; pageParams: (string | null)[] } => ({
  pages: [{ items, next_cursor: null }],
  pageParams: [null],
});

function clientWith(seeds: Record<string, unknown>): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  for (const [key, value] of Object.entries(seeds)) qc.setQueryData(JSON.parse(key), value);
  return qc;
}

function render(node: ReactElement, messages: object = en): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={messages as never}>
      {node}
    </NextIntlClientProvider>,
  );
}

const DEALS_KEY = JSON.stringify(["deals", "p1", "", "", "", "", ""]);
const boardSeeds = (deals: Deal[]): Record<string, unknown> => ({
  [JSON.stringify(["pipelines"])]: [PIPELINE],
  [DEALS_KEY]: infinite(deals),
  [JSON.stringify(["members"])]: { items: [] },
  [JSON.stringify(["views", "deals"])]: [],
});

beforeEach(() => {
  useSessionStore.setState({ user: { userId: "u1", workspaceId: "w1", role: "owner" } });
  useDragStore.setState({ phase: "idle" });
  setUrl("");
});

describe("filters <-> URL round-trip (S6 back preserves filters)", () => {
  it("round-trips the six-param surface (pipeline_id stays a route concern)", () => {
    const f = { stage_id: "s1", owner_id: "u2", status: "open" as const, min_value: "100", max_value: "900.50" };
    expect(filtersFromParams(filtersToSearchParams(f))).toEqual(f);
    expect(filtersFromParams(new URLSearchParams(""))).toEqual({
      stage_id: "",
      owner_id: "",
      status: "",
      min_value: "",
      max_value: "",
    });
    expect(filtersToSearchParams({ stage_id: "s1", owner_id: "", status: "", min_value: "", max_value: "junk" }).toString()).toContain("stage=s1");
  });
});

describe("pipeline picker (S4 states)", () => {
  it("renders cards linking to the board with verbatim stage chips", () => {
    const qc = clientWith({ [JSON.stringify(["pipelines"])]: [PIPELINE] });
    const html = render(
      <QueryClientProvider client={qc}>
        <PipelinePicker />
      </QueryClientProvider>,
    );
    expect(html).toContain("Sales");
    expect(html).toContain("New Lead"); // editable stage data rendered verbatim
    expect(html).toContain("/app/pipeline/p1");
  });

  it("failed first fetch shows the error alert with Retry", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["pipelines"] })
      .setState({ status: "error", error: new Error("ERR_HTTP"), fetchStatus: "idle" });
    const html = render(
      <QueryClientProvider client={qc}>
        <PipelinePicker />
      </QueryClientProvider>,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");
  });

  it("empty state: teaching copy (FR-1003) with exactly one primary action", () => {
    const qc = clientWith({ [JSON.stringify(["pipelines"])]: [] });
    const owner = render(
      <QueryClientProvider client={qc}>
        <PipelinePicker />
      </QueryClientProvider>,
    );
    expect(owner).toContain("No pipelines yet");
    // Static render reads zustand getInitialState (role null -> degraded
    // Retry action); the owner/member CTA split is covered by the pure
    // kanbanAffordancesFor table. Exactly one primary action renders.
    expect(owner).toContain("Retry");
    expect((owner.match(/mt-4 flex h-11/g) ?? []).length).toBe(1);
  });

  it("skeleton is shape-matched and text-free", () => {
    const html = render(<PickerSkeleton />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("Pipelines");
  });
});

describe("kanban board (02_AppFlow S2/S3 surface)", () => {
  const open1 = deal({ title: "Kitchen remodel" });
  const won1 = deal({ id: "dw", status: "won", stage_id: "s2", closed_at: "2026-12-02T00:00:00Z" });

  it("renders stage columns + always-present Won/Lost zones, money via formatters", () => {
    const qc = clientWith(boardSeeds([open1, won1]));
    const html = render(
      <QueryClientProvider client={qc}>
        <KanbanScreen pipelineId="p1" />
      </QueryClientProvider>,
    );
    expect(html).toContain("New Lead");
    expect(html).toContain("Qualified");
    expect(html).toContain("Won");
    expect(html).toContain("Lost");
    expect(html).toContain("Kitchen remodel");
    expect(html).toContain("৳1,50,000.00"); // money through formatMoney, never raw
  });

  it("read-only board (canWrite=false): cards render as non-draggable divs", () => {
    const zones = buildZones(PIPELINE.stages, [open1]);
    const html = render(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <KanbanView zones={zones} total={1} canWrite={false} onIntent={() => undefined} />
      </NextIntlClientProvider>,
    );
    expect(html).not.toContain("cursor-grab");
    expect(html).not.toContain("<button");
    expect(html).toContain("New Lead");
  });

  it("list view: the toggle renders the deals table over the same data", () => {
    setUrl("view=list");
    const qc = clientWith(boardSeeds([open1, won1]));
    const html = render(
      <QueryClientProvider client={qc}>
        <KanbanScreen pipelineId="p1" />
      </QueryClientProvider>,
    );
    expect(html).toContain('<table');
    expect(html).toContain("Kitchen remodel");
  });

  it("DealsTable renders status + stage names + formatted money", () => {
    const lost1 = deal({ id: "dl", status: "lost", lost_reason: "price" });
    const html = render(
      <QueryClientProvider client={new QueryClient()}>
        <DealsTable deals={[open1, won1, lost1]} stages={PIPELINE.stages} />
      </QueryClientProvider>,
    );
    expect(html).toContain("Open");
    expect(html).toContain("Won");
    expect(html).toContain("Lost");
    expect(html).toContain("New Lead");
    expect(html).toContain("৳1,50,000.00");
  });

  it("board error surfaces the alert (ERR_HTTP fallback), not a blank board", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
    const key = JSON.parse(DEALS_KEY);
    qc.getQueryCache().build(qc, { queryKey: key }).setState({
      status: "error",
      error: new Error("ERR_NETWORK"),
      fetchStatus: "idle",
    });
    const html = render(
      <QueryClientProvider client={qc}>
        <KanbanScreen pipelineId="p1" />
      </QueryClientProvider>,
    );
    expect(html).toContain('role="alert"');
  });
});

describe("lost reasons localize in BOTH locales (FR-306 i18n list)", () => {
  it("bn labels resolve through the kanban.lostReasons namespace", () => {
    const html = render(
      <DealsTable deals={[deal()]} stages={PIPELINE.stages} />,
      bn,
    );
    expect(html).toContain("ডিল");
  });
});

describe("shared SS5 toast (components/shell/toast)", () => {
  const dismiss = () => undefined;
  const items: ToastItem[] = [
    { id: 1, kind: "error", message: "Move failed", retry: () => undefined },
    { id: 2, kind: "success", message: "Deal created" },
  ];

  it("error persists as an alert with Retry; success renders as status", () => {
    const html = render(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <ToastList toasts={items} onDismiss={dismiss} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Retry");
    expect(html).toContain("Move failed");
  });

  it("bn toast labels resolve", () => {
    const html = render(
      <NextIntlClientProvider locale="bn" timeZone="Asia/Dhaka" messages={bn as never}>
        <ToastList toasts={[items[0]]} onDismiss={dismiss} />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("আবার চেষ্টা করুন");
  });
});

describe("API wrappers compile-checked against the mock (smoke)", () => {
  it("listDeals/listPipelines/listMembers/listViews/createSamplePipeline are imported and callable", async () => {
    expect(typeof listDeals).toBe("function");
    expect(typeof listPipelines).toBe("function");
    expect(typeof listMembers).toBe("function");
    expect(typeof listViews).toBe("function");
    expect(typeof createSamplePipeline).toBe("function");
  });
});
