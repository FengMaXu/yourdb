import React, { useEffect } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalPreviewModal from '../GlobalPreviewModal';
import { LanguageProvider } from '../../../context/LanguageContext';
import { PreviewProvider, usePreview } from '../../../context/PreviewContext';

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

const PreviewOpener: React.FC<{ url: string; title: string; fileType: string }> = ({ url, title, fileType }) => {
    const { openPreview } = usePreview();
    useEffect(() => {
        openPreview(url, title, fileType);
    }, [fileType, openPreview, title, url]);
    return null;
};

const renderModal = (url: string, title: string, fileType: string) => (
    render(
        <LanguageProvider>
            <PreviewProvider>
                <PreviewOpener url={url} title={title} fileType={fileType} />
                <GlobalPreviewModal />
            </PreviewProvider>
        </LanguageProvider>,
    )
);

describe('GlobalPreviewModal error handling and retry', () => {
    beforeEach(() => {
        localStorage.setItem('app_language', 'en');
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('preserves HTTP status code on fetch failure and recovers on Retry', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } }))
            .mockResolvedValueOnce(new Response('col1,col2\n1,2', { status: 200, headers: { 'content-type': 'text/csv' } }));

        renderModal('/api/files/sales.csv', 'sales.csv', 'csv');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('HTTP 404');

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        expect(await screen.findByText('col1')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows content-type mismatch error when non-HTML file returns text/html', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
        );

        renderModal('/api/files/report.md', 'report.md', 'md');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/HTML page instead of the expected file content/i);
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });

    it('preserves network failure detail and allows retry', async () => {
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));

        renderModal('/api/files/notes.txt', 'notes.txt', 'txt');

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/Network error/i);
        expect(alert).toHaveTextContent('Failed to fetch');
        expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });

    it('handles broken image previews via onError fallback and allows retry without closing modal', async () => {
        renderModal('/api/files/chart.png', 'chart.png', 'png');

        const img = await screen.findByRole('img', { name: 'chart.png' });
        fireEvent.error(img);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/Unable to load this image/i);
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByRole('img', { name: 'chart.png' })).toBeInTheDocument();
    });
});

const TriggerHarness: React.FC<{ url: string; title: string; fileType: string }> = ({ url, title, fileType }) => {
    const { openPreview } = usePreview();
    return (
        <div>
            <button type="button" onClick={() => openPreview(url, title, fileType)}>
                Open preview
            </button>
            <button type="button">Outside action</button>
            <GlobalPreviewModal />
        </div>
    );
};

const renderWithTrigger = (url: string, title: string, fileType: string) => (
    render(
        <LanguageProvider>
            <PreviewProvider>
                <TriggerHarness url={url} title={title} fileType={fileType} />
            </PreviewProvider>
        </LanguageProvider>,
    )
);

describe('GlobalPreviewModal accessibility and Dialog migration', () => {
    beforeEach(() => {
        localStorage.setItem('app_language', 'en');
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders modal dialog semantics, moves initial focus inside, traps focus via focus guards, and restores focus on Escape', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('hello world', { status: 200, headers: { 'content-type': 'text/plain' } }),
        );

        renderWithTrigger('/api/files/notes.txt', 'notes.txt', 'txt');

        const trigger = screen.getByRole('button', { name: 'Open preview' });
        trigger.focus();
        expect(trigger).toHaveFocus();

        fireEvent.click(trigger);

        const dialog = await screen.findByRole('dialog', { name: 'notes.txt' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(dialog.className).toContain('translate-x-0');
        expect(dialog.className).toContain('translate-y-0');

        await waitFor(() => {
            expect(dialog.contains(document.activeElement)).toBe(true);
        });

        // Base UI renders modal focus guards to wrap Tab focus inside the dialog.
        const focusGuards = Array.from(document.querySelectorAll<HTMLElement>('[data-base-ui-focus-guard]'));
        expect(focusGuards.length).toBeGreaterThanOrEqual(2);
        const lastGuard = focusGuards[focusGuards.length - 1];
        fireEvent.focus(lastGuard);
        await waitFor(() => {
            expect(dialog.contains(document.activeElement)).toBe(true);
        });

        fireEvent.keyDown(document.activeElement || dialog, { key: 'Escape' });

        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });
        await waitFor(() => {
            expect(trigger).toHaveFocus();
        });
    });

    it('supports keyboard and single-pointer alternatives for moving and resizing', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('plain text content', { status: 200, headers: { 'content-type': 'text/plain' } }),
        );

        renderModal('/api/files/notes.txt', 'notes.txt', 'txt');

        const dialog = await screen.findByRole('dialog', { name: 'notes.txt' });
        const initialLeft = parseInt(dialog.style.left, 10);
        const initialTop = parseInt(dialog.style.top, 10);
        const initialWidth = parseInt(dialog.style.width, 10);
        const initialHeight = parseInt(dialog.style.height, 10);

        const moveButton = screen.getByRole('button', { name: 'Move preview window' });
        fireEvent.keyDown(moveButton, { key: 'ArrowRight' });
        fireEvent.keyDown(moveButton, { key: 'ArrowDown' });

        expect(parseInt(dialog.style.left, 10)).toBeGreaterThan(initialLeft);
        expect(parseInt(dialog.style.top, 10)).toBeGreaterThan(initialTop);

        // Home recenters the dialog.
        fireEvent.keyDown(moveButton, { key: 'Home' });
        expect(parseInt(dialog.style.left, 10)).toBe(initialLeft);
        expect(parseInt(dialog.style.top, 10)).toBe(initialTop);

        // Move away again, then single-click the move button to recenter.
        fireEvent.keyDown(moveButton, { key: 'ArrowLeft' });
        expect(parseInt(dialog.style.left, 10)).toBeLessThan(initialLeft);
        fireEvent.click(moveButton);
        expect(parseInt(dialog.style.left, 10)).toBe(initialLeft);

        // Single-pointer expand / reset toggle button.
        const expandButton = screen.getByRole('button', { name: 'Expand preview window' });
        expect(expandButton).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(expandButton);

        const restoreButton = screen.getByRole('button', { name: 'Reset preview window size' });
        expect(restoreButton).toHaveAttribute('aria-pressed', 'true');
        expect(parseInt(dialog.style.width, 10)).toBeGreaterThan(initialWidth);
        expect(parseInt(dialog.style.height, 10)).toBeGreaterThan(initialHeight);

        fireEvent.click(restoreButton);
        expect(parseInt(dialog.style.width, 10)).toBe(initialWidth);
        expect(parseInt(dialog.style.height, 10)).toBe(initialHeight);
    });

    it('renders the resize handle as a native >=24x24px button and supports keyboard resizing', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('plain text content', { status: 200, headers: { 'content-type': 'text/plain' } }),
        );

        renderModal('/api/files/notes.txt', 'notes.txt', 'txt');

        const dialog = await screen.findByRole('dialog', { name: 'notes.txt' });
        const resizeButton = screen.getByRole('button', { name: 'Resize preview window' });

        expect(resizeButton.tagName).toBe('BUTTON');
        expect(resizeButton).toHaveAttribute('type', 'button');
        expect(resizeButton.className).toContain('min-w-6');
        expect(resizeButton.className).toContain('min-h-6');
        expect(resizeButton.className).toContain('size-6');

        const initialWidth = parseInt(dialog.style.width, 10);
        fireEvent.keyDown(resizeButton, { key: 'ArrowLeft' });
        expect(parseInt(dialog.style.width, 10)).toBeLessThan(initialWidth);

        fireEvent.keyDown(resizeButton, { key: 'Home' });
        expect(parseInt(dialog.style.width, 10)).toBe(520);
        expect(parseInt(dialog.style.height, 10)).toBe(360);
    });

    it('makes scrollable preview body, CSV container, and plain-text pre keyboard focusable', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('col1,col2\n1,2', { status: 200, headers: { 'content-type': 'text/csv' } }),
        );

        const { unmount } = renderModal('/api/files/sales.csv', 'sales.csv', 'csv');

        const bodyRegion = await screen.findByRole('region', { name: 'Preview content' });
        expect(bodyRegion).toHaveAttribute('tabindex', '0');

        const csvRegion = await screen.findByRole('region', { name: 'CSV table preview' });
        expect(csvRegion).toHaveAttribute('tabindex', '0');

        unmount();

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('line 1\nline 2', { status: 200, headers: { 'content-type': 'text/plain' } }),
        );

        renderModal('/api/files/log.txt', 'log.txt', 'txt');

        const textRegion = await screen.findByRole('region', { name: 'Text file preview' });
        expect(textRegion.tagName).toBe('PRE');
        expect(textRegion).toHaveAttribute('tabindex', '0');
    });

    it('closes the dialog when an HTML preview iframe posts preview_escape', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('<html><body><h1>Report</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
        );

        renderModal('/api/files/report.html', 'report.html', 'html');

        const iframe = await screen.findByTitle('report.html') as HTMLIFrameElement;
        expect(iframe.getAttribute('srcdoc')).toContain('preview_escape');

        const fakeWindow = {} as Window;
        Object.defineProperty(iframe, 'contentWindow', { value: fakeWindow, configurable: true });

        fireEvent(window, new MessageEvent('message', {
            source: fakeWindow,
            data: { type: 'preview_escape' },
        }));

        await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });
    });
});
