import React, { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts';
import { Download, Maximize2 } from 'lucide-react';
import { compileChart, type ChartDataset, type ChartTheme, type PresentationNotice, type SemanticsCheck } from '@data-agent/charts';
import BasisDisclosureFooter from '../common/BasisDisclosureFooter';
import { countAssumedPaths, formatNotesHeadline, type DisclosureNote } from '../tool-audit';
import { useLanguage } from '../../context/LanguageContext';
import { useOptionalPreview } from '../../context/PreviewContext';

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
    const compiled = useMemo(
        () => compileChart(widget.chartSpec, widget.dataset, { target: 'interactive', ...readChartCssTokens() }),
        [widget.chartSpec, widget.dataset],
    );

    useEffect(() => {
        if (!compiled.ok || !containerRef.current) return;
        chartRef.current ??= echarts.init(containerRef.current, null, { renderer: 'canvas' });
        chartRef.current.setOption(compiled.option, true);
    }, [compiled]);

    useEffect(() => {
        if (!containerRef.current) return;
        const observer = new ResizeObserver(() => chartRef.current?.resize());
        observer.observe(containerRef.current);
        return () => observer.disconnect();
    }, []);

    useEffect(() => () => {
        chartRef.current?.dispose();
        chartRef.current = null;
    }, []);

    if (!compiled.ok) {
        return (
            <div role="alert" className="text-[13px] text-destructive">
                {compiled.errors.map((error, index) => <div key={index}>[{error.code}] {error.message}</div>)}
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
        ? [isEn ? `field meanings declared by the model: ${declared.join(', ')}` : `字段含义由模型声明，未经业务定义核实：${declared.join('、')}`]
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
