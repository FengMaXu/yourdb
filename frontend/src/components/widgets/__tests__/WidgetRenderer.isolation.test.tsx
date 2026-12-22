import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';

let failChart = false;

vi.mock('../ChartSpecWidget', () => ({
    default: () => {
        if (failChart) throw new Error('ChartSpecWidget render crash');
        return <div data-testid="chart-ok">Chart rendered</div>;
    },
}));

const { default: WidgetRenderer } = await import('../WidgetRenderer');

describe('WidgetRenderer error isolation', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.setItem('app_language', 'en');
        failChart = false;
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });

    it('isolates a thrown ChartSpecWidget error inside the widget card with an inline Retry button', async () => {
        failChart = true;

        render(
            <LanguageProvider>
                <div>
                    <p>Surrounding chat transcript</p>
                    <WidgetRenderer
                        widget={{
                            widget_id: 'w-chart-crash',
                            kind: 'chart',
                            title: 'Quarterly Revenue',
                            contractVersion: 2,
                            chartSpec: { version: 1 },
                            dataset: { columns: ['q', 'rev'], rows: [['Q1', 100]] },
                        }}
                    />
                </div>
            </LanguageProvider>,
        );

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Unable to display this block');
        expect(alert).toHaveTextContent('ChartSpecWidget render crash');
        expect(screen.getByText('Quarterly Revenue')).toBeInTheDocument();
        expect(screen.getByText('Surrounding chat transcript')).toBeInTheDocument();

        failChart = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByTestId('chart-ok')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
