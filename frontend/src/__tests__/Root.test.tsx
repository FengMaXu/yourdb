import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Root lazy route boundary and loading state', () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.resetModules();
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorage.setItem('app_language', 'en');
        window.history.pushState({}, '', '/app');
    });

    afterEach(() => {
        consoleErrorSpy.mockRestore();
        vi.doUnmock('../App');
    });

    it('renders visible preparing state while lazy route chunk is pending', async () => {
        vi.doMock('../App', () => new Promise(() => {}));
        const { default: Root } = await import('../Root');

        render(<Root />);

        expect(screen.getByRole('status')).toHaveTextContent('Preparing yourdb...');
    });

    it('catches failed lazy chunk import with full-page fallback offering Retry and Reload', async () => {
        vi.doMock('../App', () => Promise.reject(new Error('Failed to fetch dynamically imported module')));
        const { default: Root } = await import('../Root');

        render(<Root />);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Something went wrong');
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    });
});
