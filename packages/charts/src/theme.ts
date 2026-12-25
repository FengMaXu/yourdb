/**
 * Theme tokens shared by compiled charts and the dashboard page (ADR-0008
 * decision 5). Values follow the warm-stone visual language in DESIGN.md and
 * frontend/src/styles/theme.css so charts, standalone dashboards, and the web
 * workbench share one neutral chrome and brand-orange focus.
 * Changing any value changes rendered output: bump CHART_THEME_VERSION.
 */
export const THEME = {
  /** Body text and headline numbers. */
  ink: "#1c1917",
  /** Secondary text: labels, subtitles. */
  inkSoft: "#44403c",
  /** Axis labels, captions, notes. */
  muted: "#78716c",
  /** Axis lines, tile borders and table rules. */
  rule: "#ecebe8",
  /** Gridlines inside a plot. */
  grid: "#f5f5f4",
  page: "#fafaf9",
  surface: "#ffffff",
  /** The one thing a chart wants read first (Focus + Context). */
  focus: "#c2410c",
  /** Everything a focused chart shows only for comparison: a solid warm stone, so it recedes without competing with focus. */
  context: "#d6d3d1",
  /** Semantic mapping: on target, profit, improvement. */
  good: "#047857",
  /** Semantic mapping: off target, loss, deterioration. */
  bad: "#b91c1c",
  /** Semantic mapping: baselines and reference lines. */
  neutral: "#78716c",
  /** Tooltip background. */
  tooltip: "#1c1917",
  /** Page and in-chart text, so tile titles and axis labels share one face. */
  font: "\"Segoe UI\", \"PingFang SC\", \"Microsoft YaHei\", system-ui, sans-serif",
} as const;

export type ChartTheme = { readonly [K in keyof typeof THEME]: string };

/** Merge optional theme overrides over the warm-stone defaults, ignoring empty strings. */
export function resolveTheme(override?: Partial<ChartTheme>): ChartTheme {
  if (!override) return THEME;
  const merged: Record<string, string> = { ...THEME };
  for (const [key, value] of Object.entries(override)) {
    if (typeof value === "string" && value.trim().length > 0 && key in THEME) {
      merged[key] = value.trim();
    }
  }
  return merged as unknown as ChartTheme;
}
