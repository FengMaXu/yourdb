import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';

const compileChartMock = vi.fn();
const setOptionMock = vi.fn();
const disposeMock = vi.fn();
const initMock = vi.fn(() => ({
    setOption: setOptionMock,
    resize: vi.fn(),
    dispose: disposeMock,
    getDataURL: vi.fn(),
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
    DataZoomComponent: {}, GraphicComponent: {}, GridComponent: {}, LegendComponent: {},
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
