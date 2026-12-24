import { describe, expect, it } from "vitest";
import type { ChartSpec, FieldMeta } from "@data-agent/contracts";
import { PALETTE, THEME, compileChart, type ChartDataset } from "./index.js";

const data = { kind: "publication", receiptId: "publication_1" } as const;
const sales: FieldMeta = { type: "quantitative", storage: "raw", unit: "元", additivity: "additive", label: "销售额" };
const growth: FieldMeta = { type: "quantitative", storage: "ratio", additivity: "non_additive", label: "增速" };
const regions: ChartDataset = { columns: ["region", "sales", "growth"], rows: [["华东", 120, 0.12], ["华南", 80, -0.05]] };

describe("Warm-stone defaults and runtime theme/palette overrides", () => {
  it("uses warm-stone THEME defaults and --chart-1..5 aligned PALETTE", () => {
    expect(THEME).toMatchObject({
      ink: "#1c1917",
      inkSoft: "#44403c",
      muted: "#78716c",
      rule: "#ecebe8",
      grid: "#f5f5f4",
      page: "#fafaf9",
      surface: "#ffffff",
      focus: "#c2410c",
      context: "#d6d3d1",
      good: "#047857",
      bad: "#b91c1c",
      neutral: "#78716c",
      tooltip: "#1c1917",
    });
    expect(PALETTE.slice(0, 5)).toEqual(["#c2410c", "#0f766e", "#1d4ed8", "#a16207", "#7c3aed"]);
    expect(PALETTE).toHaveLength(8);
  });

  it("merges partial theme and palette overrides in cartesian and compact density", () => {
    const spec: ChartSpec = {
      version: 1,
      data,
      fields: { sales },
      chart: {
        mark: "cartesian",
        x: { field: "region" },
        layers: [{ type: "bar", y: { field: "sales" } }],
        highlight: { values: ["华东"], tone: "focus" },
      },
    };
    const result = compileChart(spec, regions, {
      target: "interactive",
      density: "compact",
      theme: { focus: "#9a3412", muted: "#57534e", rule: "#e7e5e4", grid: "#fafaf9", tooltip: "#292524" },
      palette: ["#9a3412", "#115e59"],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.option.color).toEqual(["#9a3412", "#115e59", ...PALETTE.slice(2)]);
    const [bar] = result.option.series as { data: { itemStyle: { color: string } }[] }[];
    expect(bar!.data.map((d) => d.itemStyle.color)).toEqual(["#9a3412", THEME.context]);
    const xAxis = result.option.xAxis as { axisLabel: { color: string }; axisLine: { lineStyle: { color: string } } };
    expect(xAxis.axisLabel.color).toBe("#57534e");
    expect(xAxis.axisLine.lineStyle.color).toBe("#e7e5e4");
    const tooltip = result.option.tooltip as { backgroundColor: string; extraCssText: string };
    expect(tooltip.backgroundColor).toBe("#292524");
    expect(tooltip.extraCssText).toContain("rgba(41, 37, 36, 0.35)");
  });

  it("ignores empty override strings and falls back to warm-stone defaults", () => {
    const spec: ChartSpec = {
      version: 1,
      data,
      fields: { sales },
      chart: { mark: "cartesian", x: { field: "region" }, layers: [{ type: "bar", y: { field: "sales" } }] },
    };
    const result = compileChart(spec, regions, {
      target: "interactive",
      density: "compact",
      theme: { ink: "", muted: "   ", focus: "" },
      palette: ["", "  "],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.option.color).toEqual([...PALETTE]);
    const xAxis = result.option.xAxis as { axisLabel: { color: string } };
    expect(xAxis.axisLabel.color).toBe(THEME.muted);
    const tooltip = result.option.tooltip as { backgroundColor: string; extraCssText: string };
    expect(tooltip.backgroundColor).toBe(THEME.tooltip);
    expect(tooltip.extraCssText).toContain("rgba(28, 25, 23, 0.35)");
  });

  it("uses warm-stone theme tokens in boxplot and heatmap marks", () => {
    const boxSpec: ChartSpec = {
      version: 1,
      data,
      fields: { mn: sales, q1: sales, md: sales, q3: sales, mx: sales },
      chart: { mark: "boxplot", category: { field: "region" }, min: { field: "mn" }, q1: { field: "q1" }, median: { field: "md" }, q3: { field: "q3" }, max: { field: "mx" }, whisker: "min_max" },
    };
    const box = compileChart(boxSpec, { columns: ["region", "mn", "q1", "md", "q3", "mx"], rows: [["华东", 1, 2, 3, 4, 5]] }, {
      target: "interactive",
      theme: { grid: "#f0efed" },
      palette: ["#ea580c"],
    });
    if (!box.ok) throw new Error(JSON.stringify(box.errors));
    const [boxSeries] = box.option.series as { itemStyle: { color: string; borderColor: string } }[];
    expect(boxSeries!.itemStyle).toEqual({ color: "#f0efed", borderColor: "#ea580c" });

    const heatSpec: ChartSpec = {
      version: 1,
      data,
      fields: { growth },
      chart: { mark: "heatmap", x: { field: "region" }, y: { field: "sales" }, color: { field: "growth", scale: "diverging", midpoint: 0 } },
    };
    const heat = compileChart(heatSpec, regions, { target: "static" });
    if (!heat.ok) throw new Error(JSON.stringify(heat.errors));
    const visualMap = heat.option.visualMap as { inRange: { color: string[] } };
    expect(visualMap.inRange.color).toEqual([PALETTE[1], THEME.page, PALETTE[0]]);
  });
});
