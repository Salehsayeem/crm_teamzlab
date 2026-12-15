"use client";

import { useTranslations } from "next-intl";
import { Funnel, FunnelChart, LabelList, Tooltip } from "recharts";
import { useFormatters } from "@/lib/use-formatters";
import type { FunnelDatum } from "./model";

/**
 * The ONE funnel chart (FR-801; 04_TRD §1 pins recharts 2.15.0 to exactly
 * this screen). Tokens only — trapezoid fill/labels are §1 CSS vars, and the
 * tooltip is the §5 surface (--surface-1 bg, 1px --border, radius 8).
 * isAnimationActive={false} everywhere: chart entry/tooltip animation is NOT
 * a components/motion primitive, and rule 5 allows animations only there.
 *
 * width/height default so the component renders standalone; the screen mounts
 * it under ResponsiveContainer, which injects the measured size (clone
 * overrides the defaults). Tests render it directly with explicit dims — the
 * static-markup harness cannot measure.
 */

type TipEntry = { payload: FunnelDatum };

function FunnelTooltipContent({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<TipEntry>;
}) {
  const t = useTranslations("dashboard.funnel");
  const { money, number } = useFormatters();
  const datum = payload?.[0]?.payload;
  if (active !== true || !datum) return null;
  return (
    <div className="rounded-lg border border-border bg-surface-1 p-2 text-xs shadow-md">
      <p className="font-medium text-ink">{datum.name}</p>
      <p className="text-ink-muted">{t("dealsLabel", { count: number(String(datum.count)) })}</p>
      <p className="text-ink-muted">{money(datum.total)}</p>
      <p className="text-ink-muted">{t("probability", { p: number(String(datum.probability)) })}</p>
    </div>
  );
}

export default function FunnelChartView({
  data,
  width = 640,
  height = 280,
}: {
  data: FunnelDatum[];
  width?: number;
  height?: number;
}) {
  const t = useTranslations("dashboard.funnel");
  const { money, number } = useFormatters();
  return (
    <div>
      {/* P4.7 axe gate (WCAG 1.1.1): recharts emits each trapezoid as an
          UNNAMED role="img" <g> with no prop surface to label it. The chart is
          decorative to the a11y tree; the SAME per-stage data rides this
          sr-only list (numerals/money through the formatters, FR-105). */}
      <ul className="sr-only">
        {data.map((d) => (
          <li key={d.name}>
            {t("srItem", {
              name: d.name,
              count: number(String(d.count)),
              total: money(d.total),
              p: number(String(d.probability)),
            })}
          </li>
        ))}
      </ul>
      <div aria-hidden="true">
        <FunnelChart width={width} height={height} margin={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Tooltip content={<FunnelTooltipContent />} cursor={false} isAnimationActive={false} />
          <Funnel data={data} dataKey="count" nameKey="name" isAnimationActive={false}>
            {/* Stage name at the right edge; deal count inside the trapezoid.
                Inside text sits on var(--brand) — var(--surface-0) reads on it in
                both themes (§1 token, no raw hex). */}
            <LabelList position="right" dataKey="name" fill="var(--ink)" stroke="none" />
            <LabelList
              position="inside"
              dataKey="count"
              fill="var(--surface-0)"
              stroke="none"
              formatter={(value: number) => number(String(value))}
            />
          </Funnel>
        </FunnelChart>
      </div>
    </div>
  );
}
