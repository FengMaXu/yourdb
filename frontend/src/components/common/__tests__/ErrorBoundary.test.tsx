import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from '../ErrorBoundary';
import { LanguageProvider } from '../../../context/LanguageContext';

const ThrowingChild: React.FC<{ shouldThrow: boolean; message?: string }> = ({
    shouldThrow,
    message = 'Boom!',
}) => {
    if (shouldThrow) {
        throw new Error(message);
    }
    return <div>Healthy content</div>;
};

describe('ErrorBoundary', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.clear();
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
    });

    it('catches render errors, displays error details, and recovers on Retry click', () => {
        localStorage.setItem('app_language', 'en');
        const onReset = vi.fn();
        let shouldThrow = true;
        const DynamicChild: React.FC = () => {
            if (shouldThrow) {
                throw new Error('Widget crashed');
            }
            return <div>Healthy content</div>;
        };

        const Wrapper: React.FC = () => (
            <LanguageProvider>
                <ErrorBoundary level="widget" onReset={onReset}>
                    <DynamicChild />
                </ErrorBoundary>
            </LanguageProvider>
        );

        render(<Wrapper />);

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Unable to display this block');
        expect(alert).toHaveTextContent('Widget crashed');

        shouldThrow = false;
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        expect(onReset).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Healthy content')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('automatically recovers when resetKeys change', () => {
        localStorage.setItem('app_language', 'en');
        const { rerender } = render(
            <LanguageProvider>
                <ErrorBoundary level="panel" resetKeys={['settings']}>
                    <ThrowingChild shouldThrow={true} message="Settings panel error" />
                </ErrorBoundary>
            </LanguageProvider>,
        );

        expect(screen.getByRole('alert')).toHaveTextContent('This panel encountered an error');

        rerender(
            <LanguageProvider>
                <ErrorBoundary level="panel" resetKeys={['plugins']}>
                    <ThrowingChild shouldThrow={false} />
                </ErrorBoundary>
            </LanguageProvider>,
        );

        expect(screen.getByText('Healthy content')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('renders Retry and Reload buttons for page-level errors in Chinese and English', () => {
        localStorage.setItem('app_language', 'zh');
        render(
            <LanguageProvider>
                <ErrorBoundary level="page" showReload>
                    <ThrowingChild shouldThrow={true} message="Chunk load failed" />
                </ErrorBoundary>
            </LanguageProvider>,
        );

        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('页面加载出错');
        expect(alert).toHaveTextContent('Chunk load failed');
        expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    });
});
