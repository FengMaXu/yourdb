import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { AlertTriangle, Download, Maximize2, RotateCcw } from 'lucide-react';
import { compileChart, type ChartDataset, type PresentationNotice, type SemanticsCheck } from '@data-agent/charts';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import BasisDisclosureFooter from '../common/BasisDisclosureFooter';
import { countAssumedPaths, formatNotesHeadline, type DisclosureNote } from '../tool-audit';
import { useLanguage } from '../../context/LanguageContext';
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

type SafeCompileResult =
    | ReturnType<typeof compileChart>
    | { ok: false; thrown: string };

/**
 * A chat chart built by the Runtime: a ChartSpec plus the published rows it was
 * resolved against. It compiles in the browser for the interactive target, so
 * formatters and viewports work without any option crossing the wire.
 */
const ChartSpecWidget: React.FC<{ widget: ChartSpecWidgetData }> = ({ widget }) => {
    const { t, language } = useLanguage();
    const preview = useOptionalPreview();
    const containerRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<echarts.ECharts | null>(null);
    const [retryCount, setRetryCount] = useState(0);
    const [renderError, setRenderError] = useState<string | null>(null);

    const compiled = useMemo<SafeCompileResult>(() => {
        void retryCount;
        try {
            return compileChart(widget.chartSpec, widget.dataset, { target: 'interactive' });
        } catch (error) {
            console.error('Chart compilation threw an unexpected error:', error);
            const message = error instanceof Error ? error.message : String(error ?? '');
            return { ok: false, thrown: message.trim() || t('widgets.chartRenderErrorHint') };
        }
    }, [widget.chartSpec, widget.dataset, retryCount, t]);

    useEffect(() => {
        setRenderError(null);
    }, [widget.chartSpec, widget.dataset]);

    useEffect(() => {
        if (!compiled.ok || renderError || !containerRef.current) return;
        try {
            chartRef.current ??= echarts.init(containerRef.current, null, { renderer: 'canvas' });
            chartRef.current.setOption(compiled.option, true);
        } catch (error) {
            console.error('Chart rendering failed:', error);
            chartRef.current?.dispose();
            chartRef.current = null;
            const message = error instanceof Error ? error.message : String(error ?? '');
            setRenderError(message.trim() || t('widgets.chartRenderErrorHint'));
        }
    }, [compiled, renderError, retryCount, t]);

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
                    <p className="m-0 text-[13px] leading-relaxed">{t('widgets.chartRenderErrorHint')}</p>
                    <p
                        className="m-0 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-[12px] break-words text-destructive"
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
            <div role="alert" className="text-[13px] text-destructive">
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
        ? [t('audit.declaredFieldsShort').replace('{fields}', declared.join(t('audit.listSep')))]
        : [],
    // A chart has no link to the Basis panel, so nothing is folded into "N more".
    Number.POSITIVE_INFINITY);
    const assumedCount = countAssumedPaths(items);
    const flagged = Boolean(widget.disclosure) || items.length > 0 || declared.length > 0;
    return (
        <div>
            <div className="mb-1 flex items-center justify-end gap-1.5">
                {preview && (
                    <button
                        type="button"
                        onClick={handlePreviewImage}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-paper px-2 py-1 text-[11.5px] font-medium text-body transition-colors hover:border-border-strong hover:bg-white hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none"
                        aria-label={t('widgets.fullscreen')}
                        title={t('widgets.fullscreen')}
                    >
                        <Maximize2 className="size-3" aria-hidden="true" />
                        <span>{t('widgets.fullscreen')}</span>
                    </button>
                )}
                <button
                    type="button"
                    onClick={handleDownloadImage}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-paper px-2 py-1 text-[11.5px] font-medium text-body transition-colors hover:border-border-strong hover:bg-white hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand motion-reduce:transition-none"
                    aria-label={t('widgets.downloadImage')}
                    title={t('widgets.downloadImage')}
                >
                    <Download className="size-3" aria-hidden="true" />
                    <span>{t('widgets.downloadImage')}</span>
                </button>
            </div>
            <div ref={containerRef} data-testid="chart-spec-canvas" style={CANVAS_SIZE} />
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
