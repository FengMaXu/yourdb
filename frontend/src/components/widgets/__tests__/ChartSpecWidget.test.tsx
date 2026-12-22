import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';

const compileChartMock = vi.fn();
const setOptionMock = vi.fn();
const disposeMock = vi.fn();
const getDataURLMock = vi.fn(() => 'data:image/png;base64,iVBORw0KGgo=');
const initMock = vi.fn((_container: HTMLElement) => ({
    setOption: setOptionMock,
    resize: vi.fn(),
    dispose: disposeMock,
    getDataURL: getDataURLMock,
}));

vi.mock('@data-agent/charts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@data-agent/charts')>();
    return {
        ...actual,
        compileChart: (...args: unknown[]) => compileChartMock(...args),
    };
});

vi.mock('echarts/core', () => ({
    use: vi.fn(),
    init: initMock,
}));
vi.mock('echarts/charts', () => ({
    BarChart: {}, BoxplotChart: {}, FunnelChart: {}, HeatmapChart: {}, LineChart: {},
    PieChart: {}, SankeyChart: {}, ScatterChart: {}, SunburstChart: {}, TreemapChart: {},
}));
vi.mock('echarts/components', () => ({
    AriaComponent: {}, DataZoomComponent: {}, GraphicComponent: {}, GridComponent: {}, LegendComponent: {},
    MarkAreaComponent: {}, MarkLineComponent: {}, TooltipComponent: {}, VisualMapComponent: {},
}));
vi.mock('echarts/features', () => ({ LegacyGridContainLabel: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

const { default: ChartSpecWidget } = await import('../ChartSpecWidget');

const sampleWidget = {
    title: 'Sales Chart',
    chartSpec: { version: 1 },
    dataset: { columns: ['region', 'sales'], rows: [['East', 100]] },
};

describe('ChartSpecWidget exception handling', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.setItem('app_language', 'en');
        compileChartMock.mockReset();
        setOptionMock.mockReset();
        disposeMock.mockReset();
        initMock.mockClear();
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });

    it('catches compileChart exceptions and recovers when Retry succeeds', async () => {
        compileChartMock
            .mockImplementationOnce(() => {
                throw new Error('Malformed spec structure');
            })
            .mockReturnValueOnce({
                ok: true,
                option: { series: [] },
                notices: [],
            });

        render(
            <LanguageProvider>
                <ChartSpecWidget widget={sampleWidget} />
            </LanguageProvider>,
        );

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Unable to render chart');
        expect(alert).toHaveTextContent('Malformed spec structure');

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByTestId('chart-spec-canvas')).toBeInTheDocument();
    });

    it('catches ECharts setOption exceptions and recovers on Retry', async () => {
        compileChartMock.mockReturnValue({
            ok: true,
            option: { series: [] },
            notices: [],
        });
        setOptionMock
            .mockImplementationOnce(() => {
                throw new Error('ECharts canvas init error');
            })
            .mockImplementationOnce(() => undefined);

        render(
            <LanguageProvider>
                <ChartSpecWidget widget={sampleWidget} />
            </LanguageProvider>,
        );

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Unable to render chart');
        expect(alert).toHaveTextContent('ECharts canvas init error');
        expect(disposeMock).toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('ChartSpecWidget accessibility and data-table toggle', () => {
    beforeEach(() => {
        localStorage.setItem('app_language', 'en');
        compileChartMock.mockReset();
        setOptionMock.mockReset();
        disposeMock.mockReset();
        getDataURLMock.mockClear();
        initMock.mockClear();
        compileChartMock.mockReturnValue({
            ok: true,
            option: { aria: { enabled: true }, series: [] },
            notices: [],
        });
    });

    it('exposes a descriptive accessible name including widget.title and augments ECharts ARIA summary', async () => {
        initMock.mockImplementationOnce((container: HTMLElement) => ({
            setOption: vi.fn((...args: unknown[]) => {
                setOptionMock(...args);
                container.setAttribute('role', 'img');
                container.setAttribute('aria-label', 'This is a bar chart showing East 100.');
            }),
            resize: vi.fn(),
            dispose: disposeMock,
            getDataURL: getDataURLMock,
        }));

        render(
            <LanguageProvider>
                <ChartSpecWidget widget={sampleWidget} />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        const canvas = screen.getByTestId('chart-spec-canvas');
        expect(canvas).toHaveAttribute('role', 'img');
        expect(canvas).toHaveAttribute('aria-label', 'Sales Chart: This is a bar chart showing East 100.');
    });

    it('preserves widget.title when ECharts writes aria-label asynchronously after setOption', async () => {
        render(
            <LanguageProvider>
                <ChartSpecWidget widget={sampleWidget} />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        const canvas = screen.getByTestId('chart-spec-canvas');
        canvas.setAttribute('aria-label', 'This is a chart. The 0 series is a Bar chart.');

        await waitFor(() => {
            expect(canvas).toHaveAttribute('aria-label', 'Sales Chart: This is a chart. The 0 series is a Bar chart.');
        });
    });

    it('falls back to a localized accessible name when widget.title is absent', async () => {
        render(
            <LanguageProvider>
                <ChartSpecWidget widget={{ chartSpec: { version: 1 }, dataset: sampleWidget.dataset }} />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        const canvas = screen.getByTestId('chart-spec-canvas');
        expect(canvas).toHaveAttribute('role', 'img');
        expect(canvas).toHaveAttribute('aria-label', 'Chart');
    });

    it('toggles a semantic HTML data table with scope="col" headers and hides it on second activation', async () => {
        render(
            <LanguageProvider>
                <ChartSpecWidget
                    widget={{
                        ...sampleWidget,
                        dataset: {
                            columns: ['region', 'sales', 'active'],
                            rows: [
                                ['East', 100, true],
                                ['West', null, false],
                            ],
                        },
                    }}
                />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        const toggleButton = screen.getByRole('button', { name: 'Data table' });
        expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
        const controlsId = toggleButton.getAttribute('aria-controls');
        expect(controlsId).toBeTruthy();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();

        fireEvent.click(toggleButton);

        expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
        expect(toggleButton).toHaveAccessibleName('Hide data table');
        expect(document.getElementById(controlsId!)).toBeInTheDocument();

        const table = screen.getByRole('table');
        expect(table).toBeInTheDocument();
        expect(table.querySelector('caption')).toHaveTextContent('Sales Chart (2 rows)');

        const headers = screen.getAllByRole('columnheader');
        expect(headers.map((header) => header.textContent)).toEqual(['region', 'sales', 'active']);
        for (const header of headers) {
            expect(header).toHaveAttribute('scope', 'col');
        }

        expect(screen.getByRole('cell', { name: 'East' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: '100' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'Yes' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'West' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: '—' })).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: 'No' })).toBeInTheDocument();

        // Second activation hides the table cleanly.
        fireEvent.click(toggleButton);
        expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('caps large datasets initially with a row-count caption and allows expanding all rows', async () => {
        const rows = Array.from({ length: 25 }, (_, index) => [`Region ${index + 1}`, (index + 1) * 10]);
        render(
            <LanguageProvider>
                <ChartSpecWidget
                    widget={{
                        ...sampleWidget,
                        dataset: { columns: ['region', 'sales'], rows },
                    }}
                />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Data table' }));

        const table = screen.getByRole('table');
        expect(table.querySelector('caption')).toHaveTextContent('Sales Chart (showing 20 of 25 rows)');
        // 1 header row + 20 body rows
        expect(screen.getAllByRole('row')).toHaveLength(21);
        expect(screen.queryByRole('cell', { name: 'Region 25' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Show all 25 rows' }));
        expect(table.querySelector('caption')).toHaveTextContent('Sales Chart (25 rows)');
        expect(screen.getAllByRole('row')).toHaveLength(26);
        expect(screen.getByRole('cell', { name: 'Region 25' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Show first 20 rows' }));
        expect(screen.getAllByRole('row')).toHaveLength(21);
    });

    it('renders localized Chinese labels and captions when language is zh', async () => {
        localStorage.setItem('app_language', 'zh');
        render(
            <LanguageProvider>
                <ChartSpecWidget
                    widget={{
                        ...sampleWidget,
                        title: '区域销售额',
                    }}
                />
            </LanguageProvider>,
        );

        await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
        expect(screen.getByTestId('chart-spec-canvas')).toHaveAttribute('aria-label', '区域销售额 图表');

        const toggleButton = screen.getByRole('button', { name: '查看数据表' });
        fireEvent.click(toggleButton);

        expect(toggleButton).toHaveAccessibleName('隐藏数据表');
        const table = screen.getByRole('table');
        expect(table.querySelector('caption')).toHaveTextContent('区域销售额（共 1 行）');
    });

    it('keeps the HTML data table outside the chart canvas so PNG export uses only ECharts canvas', async () => {
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        try {
            render(
                <LanguageProvider>
                    <ChartSpecWidget widget={sampleWidget} />
                </LanguageProvider>,
            );

            await waitFor(() => expect(setOptionMock).toHaveBeenCalledTimes(1));
            fireEvent.click(screen.getByRole('button', { name: 'Data table' }));

            const canvas = screen.getByTestId('chart-spec-canvas');
            const table = screen.getByRole('table');
            expect(canvas.contains(table)).toBe(false);

            fireEvent.click(screen.getByRole('button', { name: 'Save image' }));
            expect(getDataURLMock).toHaveBeenCalledTimes(1);
            expect(getDataURLMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'png', pixelRatio: 2 }));
            expect(clickSpy).toHaveBeenCalledTimes(1);
        } finally {
            clickSpy.mockRestore();
        }
    });
});
