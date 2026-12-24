import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { PALETTE, THEME } from '@data-agent/charts';
import ChartSpecWidget, { readChartCssTokens, type ChartSpecWidgetData } from './ChartSpecWidget';

const setOptionMock = vi.fn();
const resizeMock = vi.fn();
const disposeMock = vi.fn();

class ResizeObserverStub {
    observe = vi.fn();
    disconnect = vi.fn();
}

vi.mock('echarts', () => ({
    init: vi.fn(() => ({
        setOption: setOptionMock,
        resize: resizeMock,
        dispose: disposeMock,
        getDataURL: vi.fn(() => 'data:image/png;base64,stub'),
    })),
}));

vi.mock('../../context/LanguageContext', () => ({
    useLanguage: () => ({ t: (key: string) => key, language: 'zh' }),
}));

vi.mock('../../context/PreviewContext', () => ({
    useOptionalPreview: () => null,
}));

const sampleWidget: ChartSpecWidgetData = {
    title: '区域销售额',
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
            highlight: { values: ['华东'], tone: 'focus' },
        },
    },
    dataset: {
        columns: ['region', 'sales'],
        rows: [['华东', 120], ['华南', 80]],
    },
};

describe('ChartSpecWidget runtime CSS token theme', () => {
    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        setOptionMock.mockClear();
        document.documentElement.removeAttribute('style');
    });

    it('falls back cleanly to warm-stone defaults when CSS custom properties are empty', () => {
        expect(readChartCssTokens()).toEqual({});
        render(<ChartSpecWidget widget={sampleWidget} />);
        expect(setOptionMock).toHaveBeenCalledTimes(1);
        const [option] = setOptionMock.mock.calls[0]!;
        expect(option.color).toEqual([...PALETTE]);
        expect(option.series[0].data[0].itemStyle.color).toBe(THEME.focus);
        expect(option.series[0].data[1].itemStyle.color).toBe(THEME.context);
    });

    it('reads live CSS custom properties from :root and passes them to compileChart', () => {
        document.documentElement.style.setProperty('--brand', '#9a3412');
        document.documentElement.style.setProperty('--border-strong', '#e7e5e4');
        document.documentElement.style.setProperty('--chart-1', '#ea580c');
        document.documentElement.style.setProperty('--chart-2', '#115e59');

        const tokens = readChartCssTokens();
        expect(tokens.theme).toMatchObject({ focus: '#9a3412', context: '#e7e5e4' });
        expect(tokens.palette?.slice(0, 2)).toEqual(['#ea580c', '#115e59']);

        render(<ChartSpecWidget widget={sampleWidget} />);
        expect(setOptionMock).toHaveBeenCalledTimes(1);
        const [option] = setOptionMock.mock.calls[0]!;
        expect(option.color.slice(0, 2)).toEqual(['#ea580c', '#115e59']);
        expect(option.color.slice(2)).toEqual([...PALETTE.slice(2)]);
        expect(option.series[0].data[0].itemStyle.color).toBe('#9a3412');
        expect(option.series[0].data[1].itemStyle.color).toBe('#e7e5e4');
    });
});
