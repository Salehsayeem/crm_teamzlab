import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import DashboardView, {
  DashboardSkeleton,
} from "@/components/features/dashboard/dashboard-view";
import {
  countUpStep,
  decimalToPaisa,
} from "@/components/motion/CountUp";
import { formatMoney } from "@/lib/format";
import FunnelChartView from "@/components/features/dashboard/funnel-chart";
import { funnelChartData } from "@/components/features/dashboard/model";
import type { DashboardData, FunnelRow } from "@/lib/api/dashboard";

/**
 * /app dashboard (FR-801, P3.11) static-markup harness (dues-view precedent):
 * data is seeded into the query cache, effects never run — so the §5 toast
 * and count-up animation frames are browser-path only (documented limits);
 * what IS assertable statically: tile values (final-frame equality at first
 * paint), funnel order/selection, all state branches, the skeleton shape.
 */

const kpis = {
  pipeline_open_value: "12345678.90",
  won_this_month: "50000.00",
  tasks_today: 7,
  dues_outstanding: "620.50",
};

const funnelRow = (over: Partial<FunnelRow>): FunnelRow => ({
  stage_id: "s",
  pipeline_id: "p1",
  name: "Stage",
  position: 0,
  probability: 10,
  deal_count: 0,
  total_value: "0.00",
  ...over,
});

const payload: DashboardData = {
  kpis,
  funnel: [
    funnelRow({ stage_id: "s1", pipeline_id: "p1", name: "Lead", position: 0, deal_count: 3, total_value: "3000.00", probability: 10 }),
    funnelRow({ stage_id: "s2", pipeline_id: "p1", name: "Qualified", position: 1, deal_count: 0 }),
    funnelRow({ stage_id: "s3", pipeline_id: "p2", name: "Proposal", position: 0, deal_count: 2, total_value: "900.00", probability: 80 }),
  ],
};

const emptyKpis = {
  pipeline_open_value: "0.00",
  won_this_month: "0.00",
  tasks_today: 0,
  dues_outstanding: "0.00",
};

const emptyPayload: DashboardData = {
  kpis: emptyKpis,
  funnel: [funnelRow({ stage_id: "s9", pipeline_id: "p1", name: "Lead", deal_count: 0 })],
};

function clientWith(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
}

function renderDash(qc: QueryClient, locale: "en" | "bn" = "en"): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale={locale} timeZone="Asia/Dhaka" messages={locale === "bn" ? bn : (en as never)}>
        <DashboardView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

function withData(): string {
  const qc = clientWith();
  qc.setQueryData(["dashboard"], payload);
  return renderDash(qc);
}

describe("dashboard tiles (FR-801) — 4 numbers through the formatters", () => {
  it("renders the four KPI tiles paisa-exact (en, crore grouping)", () => {
    const html = withData();
    expect(html).toContain("Pipeline value");
    expect(html).toContain("Won this month");
    expect(html).toContain("Tasks today");
    expect(html).toContain("Outstanding dues");
    expect(html).toContain("৳1,23,45,678.90");
    expect(html).toContain("৳50,000.00");
    expect(html).toContain("৳620.50");
    // tasks tile: integer count, no ".00" fraction (CountUp paisa frames stripped)
    expect(html).toMatch(/>7<\/span>/);
    expect(html).not.toContain(">7.00<");
  });

  it("bn numerals apply live through the formatters (FR-105)", () => {
    const qc = clientWith();
    qc.setQueryData(["dashboard"], payload);
    const html = renderDash(qc, "bn");
    expect(html).toContain("৳১,২৩,৪৫,৬৭৮.৯০");
  });
});

describe("funnel (FR-802) — one chart, payload order, per-pipeline selection", () => {
  it("renders the selected pipeline's stages in payload order; other pipelines excluded", () => {
    const html = withData();
    // chart mounts under ResponsiveContainer (browser-measured), so the chart
    // svg itself is browser-path; the funnel section heading is assertable:
    expect(html).toContain("Pipeline funnel");
    // only the DEFAULT selection (p1) feeds the chart — p2's stage name is
    // nowhere on screen (switcher labels carry no stage names)
    expect(html).not.toContain("Proposal");
  });

  it("charts the selected pipeline's stages in payload order inside the svg", () => {
    // ResponsiveContainer cannot measure statically, so the chart is rendered
    // directly with explicit dims (browser parity: the container injects the
    // same width/height props).
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="Asia/Dhaka" messages={en as never}>
        <FunnelChartView
          data={funnelChartData(payload.funnel.filter((r) => r.pipeline_id === "p1"))}
          width={400}
          height={280}
        />
      </NextIntlClientProvider>,
    );
    expect(html).toContain("recharts");
    expect(html.indexOf("Lead")).toBeLessThan(html.indexOf("Qualified"));
    expect(html).not.toContain("Proposal");
  });

  it("multi-pipeline switcher: both pipelines listed, first selected by default", () => {
    const html = withData();
    expect(html).toContain("Pipeline 1");
    expect(html).toContain("Pipeline 2");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Choose pipeline");
  });

  it("single pipeline: no switcher", () => {
    const qc = clientWith();
    qc.setQueryData(["dashboard"], {
      kpis,
      funnel: payload.funnel.filter((r) => r.pipeline_id === "p1"),
    });
    const html = renderDash(qc);
    expect(html).not.toContain("Choose pipeline");
  });

  it("funnel with no deals renders the teaching note, not a bare chart frame", () => {
    const qc = clientWith();
    qc.setQueryData(["dashboard"], {
      kpis: { ...kpis, pipeline_open_value: "3000.00" },
      funnel: emptyPayload.funnel,
    });
    const html = renderDash(qc);
    expect(html).toContain("No open deals");
    expect(html).not.toContain("recharts");
  });
});

describe("state branches (spec section 4) — all four live", () => {
  it("empty workspace: teaching copy + ONE primary action toward pipelines", () => {
    const qc = clientWith();
    qc.setQueryData(["dashboard"], emptyPayload);
    const html = renderDash(qc);
    expect(html).toContain("Your numbers will live here");
    expect(html).toContain('href="/app/pipeline"');
    // no chart frame, no stage names in the empty
    expect(html).not.toContain("recharts");
    expect(html).not.toContain("Proposal");
  });

  it("error: inline alert + Retry, never the empty state", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["dashboard"] })
      .setState({ status: "error", error: new Error("ERR_NETWORK"), fetchStatus: "idle" });
    const html = renderDash(qc);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Cannot reach Bikri");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Your numbers will live here");
  });

  it("403 renders the shared permission-denied panel (P3.7 surface)", () => {
    const qc = clientWith();
    qc
      .getQueryCache()
      .build(qc, { queryKey: ["dashboard"] })
      .setState({ status: "error", error: new Error("ERR_FORBIDDEN"), fetchStatus: "idle" });
    const html = renderDash(qc);
    expect(html).toContain("Permission needed");
    expect(html).toContain("ERR_FORBIDDEN");
    expect(html).not.toContain("Your numbers will live here");
  });

  it("pending under the 300ms gate renders nothing (skeleton gate)", () => {
    const html = renderDash(clientWith());
    expect(html).not.toContain("Your numbers will live here");
    expect(html).not.toContain('role="alert"');
  });
});

describe("skeleton shape (spec section 5) — pulse rects, no text", () => {
  it("shape-matched: 4 tile rects + chart block, aria-hidden, no text", () => {
    const html = renderToStaticMarkup(<DashboardSkeleton />);
    expect(html).toContain('aria-hidden="true"');
    expect((html.match(/animate-pulse/g) ?? []).length).toBe(10);
    // no text nodes anywhere in the skeleton
    expect(html).not.toMatch(/>(?!<\/div>|<\/section>)[A-Za-z]/);
  });
});

describe("count-up reuse contract — money through the CountUp paisa path", () => {
  const KPI_STRINGS = ["0.00", "500.00", "12345678.90", "1000000000.99"];

  it("every paisa-step frame is a valid 2-decimal money string (no computed floats)", () => {
    for (const kpi of KPI_STRINGS) {
      const target = decimalToPaisa(kpi);
      expect(Number.isNaN(target)).toBe(false);
      for (const elapsed of [0, 50, 150, 299]) {
        const step = countUpStep(0, target, elapsed, 300);
        expect(() =>
          formatMoney(step.text, { locale: "en", numerals: "latin" }),
        ).not.toThrow();
        expect(step.text).toMatch(/^\d+\.\d{2}$/);
      }
    }
  });

  it("settled frame equals the formatter output for the exact server string", () => {
    for (const kpi of KPI_STRINGS) {
      const target = decimalToPaisa(kpi);
      const settled = countUpStep(0, target, 300, 300);
      expect(settled.settled).toBe(true);
      expect(
        formatMoney(settled.text, { locale: "en", numerals: "latin" }),
      ).toBe(formatMoney(kpi, { locale: "en", numerals: "latin" }));
    }
  });

  it("integer counts ride the same stepper; the settled frame is the payload integer", () => {
    // the tasks tile passes String(tasks_today); mid-frames are interpolated
    // paisa (visual-only) whose fraction the view's countFormat strips
    const settled = countUpStep(0, decimalToPaisa("7"), 300, 300);
    expect(settled.settled).toBe(true);
    expect(settled.text.split(".")[0]).toBe("7");
    const mid = countUpStep(0, decimalToPaisa("7"), 150, 300);
    expect(mid.text).toMatch(/^\d+\.\d{2}$/);
    expect(Number.isNaN(decimalToPaisa(mid.text))).toBe(false);
  });

  it("static first paint already equals the final formatter output (final-frame equality)", () => {
    const html = withData();
    expect(html).toContain("৳1,23,45,678.90");
    expect(html).toContain("৳50,000.00");
    expect(html).toContain("৳620.50");
  });
});
