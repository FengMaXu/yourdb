import * as echarts from 'echarts/core';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MARKS, PALETTE, THEME, compileChart, exampleDataset, type ChartDataset } from '@data-agent/charts';
import { LanguageProvider } from '../../context/LanguageContext';
import ChartSpecWidget, { readChartCssTokens, type ChartSpecWidgetData } from './ChartSpecWidget';

const measure = { type: 'quantitative', storage: 'raw', additivity: 'additive' } as const;

const minimalSpecs: Record<string, Record<string, unknown>> = {
    cartesian: { mark: 'cartesian', x: { field: 'c' }, layers: [{ type: 'bar', y: { field: 'v' } }] },
    pie: { mark: 'pie', category: { field: 'c' }, value: { field: 'v' } },
    heatmap: { mark: 'heatmap', x: { field: 'c' }, y: { field: 'd' }, color: { field: 'v' } },
    histogram: { mark: 'histogram', start: { field: 'a' }, end: { field: 'b' }, value: { field: 'v' } },
    boxplot: {
        mark: 'boxplot',
        category: { field: 'c' },
        min: { field: 'a' },
        q1: { field: 'b' },
        median: { field: 'v' },
        q3: { field: 'q' },
        max: { field: 'e' },
        whisker: 'min_max',
    },
    waterfall: { mark: 'waterfall', step: { field: 'c' }, start: { field: 'a' }, end: { field: 'v' }, total: { field: 't' } },
    sankey: { mark: 'sankey', source: { field: 'c' }, target: { field: 'd' }, value: { field: 'v' } },
    treemap: { mark: 'treemap', path: [{ field: 'c' }, { field: 'd' }], value: { field: 'v' } },
    funnel: { mark: 'funnel', stage: { field: 'c' }, value: { field: 'v' } },
    sunburst: { mark: 'sunburst', path: [{ field: 'c' }, { field: 'd' }], value: { field: 'v' } },
};

function createCanvas2dStub(): CanvasRenderingContext2D {
    const noop = () => undefined;
    const gradient = { addColorStop: noop };
    return new Proxy(
        {
            measureText: (text: string) => ({ width: text.length * 7 }),
            createLinearGradient: () => gradient,
            createRadialGradient: () => gradient,
            createPattern: () => null,
            getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
            getLineDash: () => [],
            getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
        },
        {
            get(target, prop) {
                if (prop in target) return target[prop as keyof typeof target];
                return noop;
            },
            set() {
                return true;
            },
        },
    ) as unknown as CanvasRenderingContext2D;
}

describe('ChartSpecWidget modular echarts/core registration', () => {
    beforeAll(() => {
        vi.stubGlobal('ResizeObserver', class {
            observe() {}
            disconnect() {}
        });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => {
            if (contextId === '2d') return createCanvas2dStub();
            return null;
        });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 640 });
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 360 });
    });

    afterEach(() => {
        cleanup();
    });

    it('covers every mark registered in MARKS', () => {
        expect(Object.keys(minimalSpecs).sort()).toEqual(Object.keys(MARKS).sort());
    });

    it('renders every mark in MARKS with the registered echarts/core modules without errors', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            for (const [mark, chart] of Object.entries(minimalSpecs)) {
                const spec = {
                    version: 1,
                    data: { kind: 'publication', receiptId: 'p' },
                    fields: { a: measure, b: measure, e: measure, q: measure, v: measure },
                    chart,
                };
                const dataset = exampleDataset(spec as unknown as Parameters<typeof exampleDataset>[0]);
                const compiled = compileChart(spec, dataset, { target: 'interactive' });
                expect(compiled.ok, `mark ${mark} should compile`).toBe(true);

                const { unmount } = render(<ChartSpecWidget widget={{ title: mark, chartSpec: spec, dataset }} />);
                unmount();
            }

            expect(errorSpy).not.toHaveBeenCalled();
            expect(warnSpy.mock.calls.flat().join('\n')).not.toContain('[ECharts]');
            expect(logSpy.mock.calls.flat().join('\n')).not.toContain('[ECharts]');
        } finally {
            errorSpy.mockRestore();
            warnSpy.mockRestore();
            logSpy.mockRestore();
        }
    });

    it('renders cartesian variants and optional components (line, area, scatter, legend, dataZoom, markLine, markArea, donut graphic)', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            const variants: Array<{ name: string; chartSpec: unknown; dataset: ChartDataset }> = [
                {
                    name: 'cartesian-line-area-markLine-markArea-dataZoom',
                    chartSpec: {
                        version: 1,
                        data: { kind: 'publication', receiptId: 'p' },
                        fields: { a: measure, b: measure, ref: measure },
                        viewport: { mode: 'zoom', window: 2 },
                        chart: {
                            mark: 'cartesian',
                            x: { field: 'c' },
                            layers: [
                                { type: 'line', y: { field: 'a' } },
                                { type: 'area', y: { field: 'b' } },
                            ],
                            references: [{ field: 'ref', label: 'target' }],
                            bands: [
                                { from: 'x2', label: 'event' },
                                { from: 'x1', to: 'x2', label: 'band' },
                            ],
                        },
                    },
                    dataset: {
                        columns: ['c', 'a', 'b', 'ref'],
                        rows: [
                            ['x1', 10, 5, 15],
                            ['x2', 20, 12, 15],
                            ['x3', 30, 18, 15],
                        ],
                    },
                },
                {
                    name: 'cartesian-scatter',
                    chartSpec: {
                        version: 1,
                        data: { kind: 'publication', receiptId: 'p' },
                        fields: { a: measure, b: measure },
                        chart: {
                            mark: 'cartesian',
                            x: { field: 'a' },
                            layers: [{ type: 'scatter', y: { field: 'b' } }],
                        },
                    },
                    dataset: {
                        columns: ['a', 'b'],
                        rows: [
                            [1, 10],
                            [2, 20],
                        ],
                    },
                },
                {
                    name: 'pie-donut-graphic',
                    chartSpec: {
                        version: 1,
                        data: { kind: 'publication', receiptId: 'p' },
                        fields: { v: measure },
                        chart: {
                            mark: 'pie',
                            donut: true,
                            category: { field: 'c' },
                            value: { field: 'v' },
                        },
                    },
                    dataset: {
                        columns: ['c', 'v'],
                        rows: [
                            ['East', 60],
                            ['West', 40],
                        ],
                    },
                },
            ];

            for (const variant of variants) {
                const compiled = compileChart(variant.chartSpec, variant.dataset, { target: 'interactive' });
                expect(compiled.ok, `variant ${variant.name} should compile`).toBe(true);

                const { unmount } = render(
                    <ChartSpecWidget widget={{ title: variant.name, chartSpec: variant.chartSpec, dataset: variant.dataset }} />,
                );
                unmount();
            }

            expect(errorSpy).not.toHaveBeenCalled();
            expect(warnSpy.mock.calls.flat().join('\n')).not.toContain('[ECharts]');
            expect(logSpy.mock.calls.flat().join('\n')).not.toContain('[ECharts]');
        } finally {
            errorSpy.mockRestore();
            warnSpy.mockRestore();
            logSpy.mockRestore();
        }
    });

    it('generates an ECharts ARIA data summary via AriaComponent instead of keeping only the fallback title', () => {
        localStorage.setItem('app_language', 'en');
        const chartSpec = {
            version: 1,
            data: { kind: 'publication', receiptId: 'p' },
            fields: { sales: measure },
            chart: {
                mark: 'cartesian',
                x: { field: 'region' },
                layers: [{ type: 'bar', y: { field: 'sales' } }],
            },
        };
        const dataset: ChartDataset = {
            columns: ['region', 'sales'],
            rows: [
                ['East', 100],
                ['West', 200],
            ],
        };

        render(
            <LanguageProvider>
                <ChartSpecWidget widget={{ title: 'Sales Chart', chartSpec, dataset }} />
            </LanguageProvider>,
        );

        const canvas = screen.getByTestId('chart-spec-canvas');
        expect(canvas).toHaveAttribute('role', 'img');

        const ariaLabel = canvas.getAttribute('aria-label') ?? '';
        // Must not stay on the fallback label ("Sales Chart chart") — AriaComponent must generate a real summary.
        expect(ariaLabel).not.toBe('Sales Chart chart');
        expect(ariaLabel.startsWith('Sales Chart: ')).toBe(true);
        expect(ariaLabel).toContain('East');
        expect(ariaLabel).toContain('100');
        expect(ariaLabel).toContain('West');
        expect(ariaLabel).toContain('200');
    });

    it('falls back cleanly to warm-stone defaults when CSS custom properties are empty', () => {
        document.documentElement.removeAttribute('style');
        expect(readChartCssTokens()).toEqual({});

        const sampleWidget: ChartSpecWidgetData = {
            title: 'Regional Sales',
            chartSpec: {
                version: 1,
                data: { kind: 'publication', receiptId: 'pub_1' },
                fields: {
                    sales: { type: 'quantitative', storage: 'raw', unit: '元', additivity: 'additive', label: '销售额' },
                },
                chart: {
                    mark: 'cartesian',
                    x: { field: 'region' },
                    layers: [{ type: 'bar', y: { field: 'sales' } }],
                    highlight: { values: ['East'], tone: 'focus' },
                },
            },
            dataset: {
                columns: ['region', 'sales'],
                rows: [['East', 120], ['West', 80]],
            },
        };

        render(
            <LanguageProvider>
                <ChartSpecWidget widget={sampleWidget} />
            </LanguageProvider>,
        );

        const canvas = screen.getByTestId('chart-spec-canvas');
        const option = echarts.getInstanceByDom(canvas)?.getOption() as Record<string, any> | undefined;
        expect(option).toBeDefined();
        expect(option?.color).toEqual([...PALETTE]);
        expect(option?.series?.[0]?.data?.[0]?.itemStyle?.color).toBe(THEME.focus);
        expect(option?.series?.[0]?.data?.[1]?.itemStyle?.color).toBe(THEME.context);
        expect(option?.xAxis?.[0]?.axisLabel?.color).toBe(THEME.muted);
        expect(option?.xAxis?.[0]?.axisLine?.lineStyle?.color).toBe(THEME.rule);
        expect(option?.yAxis?.[0]?.axisLabel?.color).toBe(THEME.muted);
        expect(option?.yAxis?.[0]?.splitLine?.lineStyle?.color).toBe(THEME.grid);
        expect(option?.tooltip?.[0]?.backgroundColor).toBe(THEME.tooltip);
        expect(option?.tooltip?.[0]?.textStyle?.color).toBe(THEME.surface);
    });

    it('reads live CSS custom properties from :root and passes them to compileChart', async () => {
        try {
            document.documentElement.style.setProperty('--brand', '#9a3412');
            document.documentElement.style.setProperty('--border-strong', '#e7e5e4');
            document.documentElement.style.setProperty('--muted-foreground', '#57534e');
            document.documentElement.style.setProperty('--border', '#d6d3d1');
            document.documentElement.style.setProperty('--muted', '#f0efed');
            document.documentElement.style.setProperty('--foreground', '#292524');
            document.documentElement.style.setProperty('--background', '#fffbeb');
            document.documentElement.style.setProperty('--chart-1', '#ea580c');
            document.documentElement.style.setProperty('--chart-2', '#115e59');

            const tokens = readChartCssTokens();
            expect(tokens.theme).toMatchObject({
                focus: '#9a3412',
                context: '#e7e5e4',
                muted: '#57534e',
                rule: '#d6d3d1',
                grid: '#f0efed',
                tooltip: '#292524',
                surface: '#fffbeb',
            });
            expect(tokens.palette?.slice(0, 2)).toEqual(['#ea580c', '#115e59']);

            const sampleWidget: ChartSpecWidgetData = {
                title: 'Regional Sales',
                chartSpec: {
                    version: 1,
                    data: { kind: 'publication', receiptId: 'pub_1' },
                    fields: {
                        sales: { type: 'quantitative', storage: 'raw', unit: '元', additivity: 'additive', label: '销售额' },
                    },
                    chart: {
                        mark: 'cartesian',
                        x: { field: 'region' },
                        layers: [{ type: 'bar', y: { field: 'sales' } }],
                        highlight: { values: ['East'], tone: 'focus' },
                    },
                },
                dataset: {
                    columns: ['region', 'sales'],
                    rows: [['East', 120], ['West', 80]],
                },
            };

            render(
                <LanguageProvider>
                    <ChartSpecWidget widget={sampleWidget} />
                </LanguageProvider>,
            );

            const canvas = screen.getByTestId('chart-spec-canvas');
            const option = echarts.getInstanceByDom(canvas)?.getOption() as Record<string, any> | undefined;
            expect(option).toBeDefined();
            expect(option?.color?.slice(0, 2)).toEqual(['#ea580c', '#115e59']);
            expect(option?.color?.slice(2)).toEqual([...PALETTE.slice(2)]);
            expect(option?.series?.[0]?.data?.[0]?.itemStyle?.color).toBe('#9a3412');
            expect(option?.series?.[0]?.data?.[1]?.itemStyle?.color).toBe('#e7e5e4');
            expect(option?.xAxis?.[0]?.axisLabel?.color).toBe('#57534e');
            expect(option?.xAxis?.[0]?.axisLine?.lineStyle?.color).toBe('#d6d3d1');
            expect(option?.yAxis?.[0]?.splitLine?.lineStyle?.color).toBe('#f0efed');
            expect(option?.tooltip?.[0]?.backgroundColor).toBe('#292524');
            expect(option?.tooltip?.[0]?.textStyle?.color).toBe('#fffbeb');

            // Verify runtime theme switching (e.g. toggling .dark and updating CSS tokens) recompiles the chart.
            document.documentElement.classList.add('dark');
            document.documentElement.style.setProperty('--muted-foreground', '#a8a29e');
            document.documentElement.style.setProperty('--foreground', '#fafaf9');

            await vi.waitFor(() => {
                const updated = echarts.getInstanceByDom(canvas)?.getOption() as Record<string, any> | undefined;
                expect(updated?.xAxis?.[0]?.axisLabel?.color).toBe('#a8a29e');
                expect(updated?.tooltip?.[0]?.backgroundColor).toBe('#fafaf9');
            });
        } finally {
            document.documentElement.classList.remove('dark');
            document.documentElement.removeAttribute('style');
        }
    });
});
