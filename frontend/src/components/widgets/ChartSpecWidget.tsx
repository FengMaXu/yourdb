import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import {
    BarChart,
    BoxplotChart,
    FunnelChart,
    HeatmapChart,
    LineChart,
    PieChart,
    SankeyChart,
    ScatterChart,
    SunburstChart,
    TreemapChart,
} from 'echarts/charts';
import {
    AriaComponent,
    DataZoomComponent,
    GraphicComponent,
    GridComponent,
    LegendComponent,
    MarkAreaComponent,
    MarkLineComponent,
    TooltipComponent,
    VisualMapComponent,
} from 'echarts/components';
import { LegacyGridContainLabel } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import { AlertTriangle, Download, Maximize2, RotateCcw, Table2 } from 'lucide-react';
import { compileChart, type ChartDataset, type ChartTheme, type PresentationNotice, type SemanticsCheck } from '@data-agent/charts';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import BasisDisclosureFooter from '../common/BasisDisclosureFooter';
import { countAssumedPaths, formatNotesHeadline, type DisclosureNote } from '../tool-audit';
import { formatTemplate, useLanguage } from '../../context/LanguageContext';
import { useOptionalPreview } from '../../context/PreviewContext';

echarts.use([
    CanvasRenderer,
    LegacyGridContainLabel,
    BarChart,
    LineChart,
    ScatterChart,
    PieChart,
    HeatmapChart,
    BoxplotChart,
    SankeyChart,
    TreemapChart,
    FunnelChart,
    SunburstChart,
    AriaComponent,
    GridComponent,
    TooltipComponent,
    LegendComponent,
    DataZoomComponent,
    VisualMapComponent,
    GraphicComponent,
    MarkLineComponent,
    MarkAreaComponent,
]);

export interface ChartSpecWidgetData {
    readonly title?: string;
    readonly chartSpec: unknown;
    readonly dataset: ChartDataset;
    readonly notices?: readonly PresentationNotice[];
    /** The source receipts' disclosure summary: model-facing text, not shown here. */
    readonly disclosure?: string;
    /** The source receipts' disclosure, structured. */
    readonly disclosureItems?: readonly DisclosureNote[];
    readonly declaredFields?: readonly string[];
    /** Declared semantics the published result's profile makes doubtful. */
    readonly semanticChecks?: readonly SemanticsCheck[];
    /** Set when the rows are a derived dataset: what it was computed from. */
    readonly derivedFrom?: string;
}

/** ECharts measures its box when it mounts, so the size is set inline: it must hold wherever the widget renders, stylesheet or not. */
const CANVAS_SIZE = { width: '100%', height: 360 } as const;

const CHART_PALETTE_TOKENS = ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5'] as const;

const CHART_THEME_TOKENS: ReadonlyArray<readonly [keyof ChartTheme, string]> = [
    ['ink', '--foreground'],
    ['inkSoft', '--body-strong'],
    ['muted', '--muted-foreground'],
    ['rule', '--border'],
    ['grid', '--muted'],
    ['page', '--paper'],
    ['surface', '--background'],
    ['focus', '--brand'],
    ['context', '--border-strong'],
    ['good', '--success'],
    ['bad', '--destructive'],
    ['neutral', '--muted-foreground'],
    ['tooltip', '--foreground'],
];

/** Read live CSS custom properties from :root; returns empty overrides when tokens are absent (e.g. jsdom/SSR). */
export function readChartCssTokens(): { readonly theme?: Partial<ChartTheme>; readonly palette?: readonly string[] } {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return {};
    const style = getComputedStyle(document.documentElement);
    const read = (token: string) => style.getPropertyValue(token).trim();

    const themeEntries: Partial<Record<keyof ChartTheme, string>> = {};
    let hasTheme = false;
    for (const [key, token] of CHART_THEME_TOKENS) {
        const value = read(token);
        if (value) {
            themeEntries[key] = value;
            hasTheme = true;
        }
    }

    const paletteValues = CHART_PALETTE_TOKENS.map(read);
    const hasPalette = paletteValues.some((value) => value.length > 0);

    return {
        ...(hasTheme ? { theme: themeEntries } : {}),
        ...(hasPalette ? { palette: paletteValues } : {}),
    };
}

/** Initial row limit in the expandable data table so large datasets keep chat scrolling responsive. */
const INITIAL_DATA_TABLE_ROWS = 20;

type SafeCompileResult =
    | ReturnType<typeof compileChart>
    | { ok: false; thrown: string };

const formatTableCell = (value: unknown, t: (key: string) => string): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? t('widgets.true') : t('widgets.false');
    if (typeof value === 'object') {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
};

const syncChartAccessibleName = (
    container: HTMLDivElement | null,
    title: string,
    fallbackLabel: string,
    echartsSummary: string | null,
) => {
    if (!container) return;
    if (!container.getAttribute('role')) {
        container.setAttribute('role', 'img');
    }
    const desired = echartsSummary
        ? (title && !echartsSummary.includes(title) ? `${title}: ${echartsSummary}` : echartsSummary)
        : fallbackLabel;
    if (container.getAttribute('aria-label') !== desired) {
        container.setAttribute('aria-label', desired);
    }
};

/**
 * A chat chart built by the Runtime: a ChartSpec plus the published rows it was
 * resolved against. It compiles in the browser for the interactive target, so
 * formatters and viewports work without any option crossing the wire.
 */
const ChartSpecWidget: React.FC<{ widget: ChartSpecWidgetData }> = ({ widget }) => {
    const { t, language } = useLanguage();
    const preview = useOptionalPreview();
    const dataTableId = useId();
    const containerRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<echarts.ECharts | null>(null);
    const echartsSummaryRef = useRef<string | null>(null);
    const [retryCount, setRetryCount] = useState(0);
    const [themeRevision, setThemeRevision] = useState(0);
    const [renderError, setRenderError] = useState<string | null>(null);
    const [showDataTable, setShowDataTable] = useState(false);
    const [showAllTableRows, setShowAllTableRows] = useState(false);

    useEffect(() => {
        if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
        const observer = new MutationObserver(() => {
            setThemeRevision((revision) => revision + 1);
        });
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['class', 'style', 'data-theme'],
        });
        return () => observer.disconnect();
    }, []);

    const trimmedTitle = widget.title?.trim() ?? '';
    const fallbackChartLabel = trimmedTitle
        ? formatTemplate(t('widgets.chartAccessibleLabelWithTitle'), { title: trimmedTitle })
        : t('widgets.chartAccessibleLabel');

    const compiled = useMemo<SafeCompileResult>(() => {
        void retryCount;
        void themeRevision;
        try {
            return compileChart(widget.chartSpec, widget.dataset, { target: 'interactive', ...readChartCssTokens() });
        } catch (error) {
            console.error('Chart compilation threw an unexpected error:', error);
            const message = error instanceof Error ? error.message : String(error ?? '');
            return { ok: false, thrown: message.trim() || t('widgets.chartRenderErrorHint') };
        }
    }, [widget.chartSpec, widget.dataset, retryCount, themeRevision, t]);

    useEffect(() => {
        setRenderError(null);
        setShowAllTableRows(false);
        echartsSummaryRef.current = null;
    }, [widget.chartSpec, widget.dataset]);

    useEffect(() => {
        if (!compiled.ok || renderError || !containerRef.current) return;
        const container = containerRef.current;
        try {
            chartRef.current ??= echarts.init(container, null, { renderer: 'canvas' });
            const previousLabel = container.getAttribute('aria-label')?.trim() ?? '';
            chartRef.current.setOption(compiled.option, true);
            const generatedLabel = container.getAttribute('aria-label')?.trim() ?? '';
            if (generatedLabel && generatedLabel !== previousLabel) {
                echartsSummaryRef.current = generatedLabel;
            }
            syncChartAccessibleName(container, trimmedTitle, fallbackChartLabel, echartsSummaryRef.current);
        } catch (error) {
            console.error('Chart rendering failed:', error);
            chartRef.current?.dispose();
            chartRef.current = null;
            const message = error instanceof Error ? error.message : String(error ?? '');
            setRenderError(message.trim() || t('widgets.chartRenderErrorHint'));
        }
    }, [compiled, renderError, retryCount, t, trimmedTitle, fallbackChartLabel]);

    useEffect(() => {
        if (!compiled.ok || renderError) return;
        syncChartAccessibleName(containerRef.current, trimmedTitle, fallbackChartLabel, echartsSummaryRef.current);
    }, [compiled.ok, renderError, trimmedTitle, fallbackChartLabel]);

    useEffect(() => {
        if (!compiled.ok || renderError || !containerRef.current || typeof MutationObserver === 'undefined') return;
        const container = containerRef.current;
        const observer = new MutationObserver(() => {
            const current = container.getAttribute('aria-label')?.trim() ?? '';
            if (!current || current === fallbackChartLabel) return;
            const expected = echartsSummaryRef.current && trimmedTitle && !echartsSummaryRef.current.includes(trimmedTitle)
                ? `${trimmedTitle}: ${echartsSummaryRef.current}`
                : echartsSummaryRef.current;
            if (current === expected) return;
            echartsSummaryRef.current = current;
            syncChartAccessibleName(container, trimmedTitle, fallbackChartLabel, echartsSummaryRef.current);
        });
        observer.observe(container, { attributes: true, attributeFilter: ['aria-label'] });
        return () => observer.disconnect();
    }, [compiled.ok, renderError, trimmedTitle, fallbackChartLabel]);

    useEffect(() => {
        if (!containerRef.current) return;
        const observer = new ResizeObserver(() => chartRef.current?.resize());
        observer.observe(containerRef.current);
        return () => observer.disconnect();
    }, [compiled.ok, renderError]);

    useEffect(() => () => {
        chartRef.current?.dispose();
        chartRef.current = null;
    }, []);

    const handleRetry = () => {
        chartRef.current?.dispose();
        chartRef.current = null;
        echartsSummaryRef.current = null;
        setRenderError(null);
        setRetryCount((count) => count + 1);
    };

    const thrownCompileError = !compiled.ok && 'thrown' in compiled ? compiled.thrown : null;
    const unexpectedError = thrownCompileError ?? renderError;
    if (unexpectedError) {
        return (
            <Alert variant="destructive" className="p-3">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <AlertTitle>{t('widgets.chartRenderError')}</AlertTitle>
                <AlertDescription className="mt-1 space-y-2.5 text-body">
                    <p className="m-0 text-ui-xs leading-relaxed">{t('widgets.chartRenderErrorHint')}</p>
                    <p
                        className="m-0 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-xs break-words text-destructive"
                        aria-label={t('errorBoundary.details')}
                    >
                        {unexpectedError}
                    </p>
                    <div className="pt-0.5">
                        <Button type="button" variant="outline" size="sm" onClick={handleRetry}>
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                            <span>{t('errorBoundary.retry')}</span>
                        </Button>
                    </div>
                </AlertDescription>
            </Alert>
        );
    }

    if (!compiled.ok) {
        const errors = 'errors' in compiled ? compiled.errors : [];
        return (
            <div role="alert" className="text-ui-xs text-destructive">
                {errors.map((error, index) => <div key={index}>[{error.code}] {error.message}</div>)}
            </div>
        );
    }

    const exportPngDataUrl = () => {
        if (!chartRef.current) return null;
        const backgroundColor = typeof document !== 'undefined'
            ? getComputedStyle(document.documentElement).getPropertyValue('--background').trim() || undefined
            : undefined;
        return chartRef.current.getDataURL({
            type: 'png',
            pixelRatio: 2,
            ...(backgroundColor ? { backgroundColor } : {}),
        });
    };

    const handlePreviewImage = () => {
        if (!preview) return;
        const dataUrl = exportPngDataUrl();
        if (!dataUrl) return;
        preview.openPreview(dataUrl, widget.title || 'chart.png', 'png');
    };

    const handleDownloadImage = () => {
        const dataUrl = exportPngDataUrl();
        if (!dataUrl) return;
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = `${(widget.title || 'chart').replace(/[\\/:*?"<>|]/g, '_')}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    const notices = compiled.notices;
    const checks = widget.semanticChecks ?? [];
    // Same reading as the answer footer: a trust badge and one line of what to watch;
    // the per-clause detail lives in the Basis panel, never as the raw summary here.
    const items = widget.disclosureItems ?? [];
    const declared = widget.declaredFields ?? [];
    const isEn = language === 'en';
    const headline = formatNotesHeadline(items, isEn, declared.length > 0
        ? [formatTemplate(t('audit.declaredFieldsShort'), { fields: declared.join(t('audit.listSep')) })]
        : [],
    // A chart has no link to the Basis panel, so nothing is folded into "N more".
    Number.POSITIVE_INFINITY);
    const assumedCount = countAssumedPaths(items);
    const flagged = Boolean(widget.disclosure) || items.length > 0 || declared.length > 0;

    const columns = widget.dataset.columns;
    const rows = widget.dataset.rows;
    const totalRows = rows.length;
    const hasOverflowRows = totalRows > INITIAL_DATA_TABLE_ROWS;
    const visibleRows = showAllTableRows || !hasOverflowRows ? rows : rows.slice(0, INITIAL_DATA_TABLE_ROWS);
    const isTruncated = visibleRows.length < totalRows;
    const dataTableToggleLabel = showDataTable ? t('widgets.hideDataTable') : t('widgets.showDataTable');
    const tableRegionLabel = trimmedTitle
        ? formatTemplate(t('widgets.chartDataTableRegionWithTitle'), { title: trimmedTitle })
        : t('widgets.chartDataTableRegion');
    const tableCaption = isTruncated
        ? (trimmedTitle
            ? formatTemplate(t('widgets.chartDataTableCaptionWithTitleTruncated'), {
                title: trimmedTitle,
                shown: String(visibleRows.length),
                total: String(totalRows),
            })
            : formatTemplate(t('widgets.chartDataTableCaptionTruncated'), {
                shown: String(visibleRows.length),
                total: String(totalRows),
            }))
        : (trimmedTitle
            ? formatTemplate(t('widgets.chartDataTableCaptionWithTitle'), {
                title: trimmedTitle,
                total: String(totalRows),
            })
            : formatTemplate(t('widgets.chartDataTableCaption'), {
                total: String(totalRows),
            }));

    return (
        <div>
            <div className="mb-1 flex flex-wrap items-center justify-end gap-1.5">
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    onClick={() => setShowDataTable((prev) => !prev)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-caption font-medium transition-colors hover:border-border-strong hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none ${showDataTable ? 'border-border-strong bg-background text-foreground' : 'border-border bg-paper text-body'}`}
                    aria-expanded={showDataTable}
                    aria-controls={dataTableId}
                    title={dataTableToggleLabel}
                >
                    <Table2 className="size-3" aria-hidden="true" />
                    <span>{dataTableToggleLabel}</span>
                </Button>
                {preview && (
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        onClick={handlePreviewImage}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-paper px-2 py-1 text-caption font-medium text-body transition-colors hover:border-border-strong hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none"
                        aria-label={t('widgets.fullscreen')}
                        title={t('widgets.fullscreen')}
                    >
                        <Maximize2 className="size-3" aria-hidden="true" />
                        <span>{t('widgets.fullscreen')}</span>
                    </Button>
                )}
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    onClick={handleDownloadImage}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-paper px-2 py-1 text-caption font-medium text-body transition-colors hover:border-border-strong hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none"
                    aria-label={t('widgets.downloadImage')}
                    title={t('widgets.downloadImage')}
                >
                    <Download className="size-3" aria-hidden="true" />
                    <span>{t('widgets.downloadImage')}</span>
                </Button>
            </div>
            <div
                ref={containerRef}
                data-testid="chart-spec-canvas"
                role="img"
                aria-label={fallbackChartLabel}
                style={CANVAS_SIZE}
            />
            {showDataTable && (
                <div
                    id={dataTableId}
                    className="mt-2 rounded-md border border-border bg-paper"
                >
                    <div className="max-h-80 overflow-y-auto rounded-[inherit]">
                        <Table
                            containerLabel={tableRegionLabel}
                            className="text-xs"
                        >
                            <TableCaption className="my-2 px-3 text-left text-caption">
                                {tableCaption}
                            </TableCaption>
                            <TableHeader>
                                <TableRow>
                                    {columns.map((column, colIndex) => (
                                        <TableHead
                                            key={`${column}-${colIndex}`}
                                            scope="col"
                                            className="h-8 bg-muted/40 px-2.5 text-caption font-semibold text-foreground"
                                        >
                                            {column}
                                        </TableHead>
                                    ))}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {visibleRows.length === 0 ? (
                                    <TableRow>
                                        <TableCell
                                            colSpan={Math.max(columns.length, 1)}
                                            className="px-2.5 py-3 text-center text-muted-foreground"
                                        >
                                            {t('widgets.noData')}
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    visibleRows.map((row, rowIndex) => (
                                        <TableRow key={rowIndex}>
                                            {columns.map((column, colIndex) => {
                                                const cell = row[colIndex];
                                                const isNumeric = typeof cell === 'number' && Number.isFinite(cell);
                                                return (
                                                    <TableCell
                                                        key={`${column}-${colIndex}`}
                                                        className={`px-2.5 py-1.5 text-body${isNumeric ? ' tabular-nums' : ''}`}
                                                    >
                                                        {formatTableCell(cell, t)}
                                                    </TableCell>
                                                );
                                            })}
                                        </TableRow>
                                    ))
                                )}
                            </TableBody>
                        </Table>
                    </div>
                    {hasOverflowRows && (
                        <div className="flex items-center justify-end border-t border-border px-2.5 py-1.5">
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                onClick={() => setShowAllTableRows((prev) => !prev)}
                                className="inline-flex cursor-pointer items-center rounded-md border border-border bg-paper px-2 py-1 text-caption font-medium text-body transition-colors hover:border-border-strong hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none"
                            >
                                {showAllTableRows
                                    ? formatTemplate(t('widgets.chartDataTableCollapseRows'), { count: String(INITIAL_DATA_TABLE_ROWS) })
                                    : formatTemplate(t('widgets.expandRows'), { count: String(totalRows) })}
                            </Button>
                        </div>
                    )}
                </div>
            )}
            {(notices.length > 0 || checks.length > 0 || widget.derivedFrom || flagged) && (
                <BasisDisclosureFooter
                    basis={widget.derivedFrom}
                    notices={notices}
                    checks={checks}
                    disclosure={headline}
                    assumedCount={assumedCount}
                    verified={!flagged}
                />
            )}
        </div>
    );
};

export default ChartSpecWidget;
