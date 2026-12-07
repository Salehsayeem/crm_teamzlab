import { describe, expect, it } from "vitest";
import {
  funnelChartData,
  isFreshWorkspace,
  kpisAllZero,
  pipelineIdList,
  resolveSelectedPipeline,
  rowsForPipeline,
} from "@/components/features/dashboard/model";
import type { FunnelRow } from "@/lib/api/dashboard";

/**
 * Dashboard view-model (FR-801/802, P3.11): payload -> view-model mapping.
 * Server order is CONTRACT (pipeline position, then stage position) with
 * empty stages retained — mapping preserves both; selection is client-side
 * over distinct pipeline_ids, first-in-payload-order default; money strings
 * pass through untouched (rule 2: no computed floats anywhere).
 */

const row = (over: Partial<FunnelRow> = {}): FunnelRow => ({
  stage_id: "s",
  pipeline_id: "p1",
  name: "Stage",
  position: 0,
  probability: 10,
  deal_count: 0,
  total_value: "0.00",
  ...over,
});

describe("kpisAllZero", () => {
  it("reads zero without numeric parsing", () => {
    expect(
      kpisAllZero({
        pipeline_open_value: "0.00",
        won_this_month: "0",
        tasks_today: 0,
        dues_outstanding: "0.0",
      }),
    ).toBe(true);
  });

  it("any nonzero KPI defeats the fresh-workspace empty", () => {
    expect(
      kpisAllZero({
        pipeline_open_value: "0.00",
        won_this_month: "1.00",
        tasks_today: 0,
        dues_outstanding: "0.00",
      }),
    ).toBe(false);
    expect(
      kpisAllZero({
        pipeline_open_value: "0.00",
        won_this_month: "0.00",
        tasks_today: 1,
        dues_outstanding: "0.00",
      }),
    ).toBe(false);
  });
});

const funnel = [
  row({ stage_id: "s1", pipeline_id: "p1", name: "Lead", position: 0, deal_count: 3, total_value: "3000.00" }),
  // empty stage retained by the server LEFT JOIN — mapping must keep it
  row({ stage_id: "s2", pipeline_id: "p1", name: "Qualified", position: 1, deal_count: 0 }),
  row({ stage_id: "s3", pipeline_id: "p2", name: "Proposal", position: 0, deal_count: 2, total_value: "900.00" }),
];

describe("pipeline selection (multi-pipeline, client-side only)", () => {
  it("lists distinct pipeline_ids in first payload-appearance order", () => {
    expect(pipelineIdList(funnel)).toEqual(["p1", "p2"]);
  });

  it("defaults to the first pipeline by payload position", () => {
    expect(resolveSelectedPipeline(funnel, null)).toBe("p1");
  });

  it("keeps the requested pipeline while it exists; falls back to first", () => {
    expect(resolveSelectedPipeline(funnel, "p2")).toBe("p2");
    expect(resolveSelectedPipeline(funnel, "gone")).toBe("p1");
  });

  it("resolves to null only on an empty payload", () => {
    expect(resolveSelectedPipeline([], null)).toBe(null);
  });
});

describe("rowsForPipeline — payload order + empty-stage retention", () => {
  it("keeps server order and retains zero-count stages", () => {
    const rows = rowsForPipeline(funnel, "p1");
    expect(rows.map((r) => r.stage_id)).toEqual(["s1", "s2"]);
    expect(rows.some((r) => r.deal_count === 0)).toBe(true);
  });

  it("empty payload yields no rows and no chart data", () => {
    expect(rowsForPipeline([], "p1")).toEqual([]);
    expect(funnelChartData([])).toEqual([]);
  });
});

describe("funnelChartData — tooltip fields pass through untouched", () => {
  it("maps counts + money strings without numeric conversion", () => {
    const datum = funnelChartData(funnel)[0];
    expect(datum?.name).toBe("Lead");
    expect(datum?.count).toBe(3);
    expect(datum?.total).toBe("3000.00");
    expect(typeof datum?.total).toBe("string");
    expect(datum?.probability).toBe(10);
    expect(datum?.fill).toBe("var(--brand)");
  });

  it("retains empty stages as zero-count chart data (FR-802)", () => {
    const data = funnelChartData(funnel.filter((r) => r.pipeline_id === "p1"));
    expect(data.map((d) => d.name)).toEqual(["Lead", "Qualified"]);
    expect(data[1]?.count).toBe(0);
  });
});

describe("isFreshWorkspace — all-zero KPIs / no funnel deals", () => {
  const zeroKpis = {
    pipeline_open_value: "0.00",
    won_this_month: "0.00",
    tasks_today: 0,
    dues_outstanding: "0.00",
  };

  it("zero KPIs + zero deals everywhere = fresh workspace", () => {
    expect(isFreshWorkspace({ kpis: zeroKpis, funnel: funnel })).toBe(false);
    expect(
      isFreshWorkspace({
        kpis: zeroKpis,
        funnel: [row({ pipeline_id: "p1", deal_count: 0, total_value: "0.00" })],
      }),
    ).toBe(true);
    expect(isFreshWorkspace({ kpis: zeroKpis, funnel: [] })).toBe(true);
  });

  it("a deal anywhere, or any nonzero KPI, defeats the empty", () => {
    expect(
      isFreshWorkspace({
        kpis: { ...zeroKpis, pipeline_open_value: "1.00" },
        funnel: [],
      }),
    ).toBe(false);
    expect(
      isFreshWorkspace({
        kpis: zeroKpis,
        funnel: [row({ pipeline_id: "p3", deal_count: 1 })],
      }),
    ).toBe(false);
  });
});
