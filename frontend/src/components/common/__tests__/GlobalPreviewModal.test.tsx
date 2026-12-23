import React, { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalPreviewModal from '../GlobalPreviewModal';
import { LanguageProvider } from '../../../context/LanguageContext';
import { PreviewProvider, usePreview } from '../../../context/PreviewContext';

class DefaultMockResizeObserver {
    observe() {}
    disconnect() {}
}

vi.stubGlobal('ResizeObserver', DefaultMockResizeObserver);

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

    it('observes the mounted preview content region for HTML iframe scaling on first open, resize, close, and reopen', async () => {
        interface ObserverRecord {
            callback: ResizeObserverCallback;
            observe: ReturnType<typeof vi.fn>;
            disconnect: ReturnType<typeof vi.fn>;
        }
        const observers: ObserverRecord[] = [];
        class TrackingResizeObserver {
            private readonly record: ObserverRecord;
            constructor(callback: ResizeObserverCallback) {
                this.record = {
                    callback,
                    observe: vi.fn(),
                    disconnect: vi.fn(),
                };
                observers.push(this.record);
            }
            observe(target: Element) {
                this.record.observe(target);
            }
            unobserve() {}
            disconnect() {
                this.record.disconnect();
            }
        }

        vi.stubGlobal('ResizeObserver', TrackingResizeObserver);
        vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(
            new Response('<html><body><h1>Dashboard</h1></body></html>', {
                status: 200,
                headers: { 'content-type': 'text/html' },
            }),
        ));

        try {
            renderWithTrigger('/api/files/dashboard.html', 'dashboard.html', 'html');

            const trigger = screen.getByRole('button', { name: 'Open preview' });
            expect(observers).toHaveLength(0);

            // First open: Base UI Portal mounts the content region after dialogOpen turns true.
            fireEvent.click(trigger);

            const firstRegion = await screen.findByRole('region', { name: 'Preview content' });
            const firstIframe = await screen.findByTitle('dashboard.html');
            const firstWrapper = firstIframe.parentElement as HTMLDivElement;

            await waitFor(() => {
                expect(observers).toHaveLength(1);
                expect(observers[0].observe).toHaveBeenCalledTimes(1);
                expect(observers[0].observe).toHaveBeenCalledWith(firstRegion);
            });

            // Narrow container scales down the 1440px base HTML preview.
            act(() => {
                observers[0].callback(
                    [{ target: firstRegion, contentRect: { width: 720, height: 500 } } as unknown as ResizeObserverEntry],
                    {} as ResizeObserver,
                );
            });
            expect(firstWrapper.style.transform).toBe('scale(0.5)');
            expect(firstWrapper.style.width).toBe('1440px');
            expect(firstWrapper.style.height).toBe('1000px');

            // Further narrowing scales proportionally.
            act(() => {
                observers[0].callback(
                    [{ target: firstRegion, contentRect: { width: 360, height: 600 } } as unknown as ResizeObserverEntry],
                    {} as ResizeObserver,
                );
            });
            expect(firstWrapper.style.transform).toBe('scale(0.25)');
            expect(firstWrapper.style.width).toBe('1440px');
            expect(firstWrapper.style.height).toBe('2400px');

            // Wide container restores 1:1 scale and expands to available width.
            act(() => {
                observers[0].callback(
                    [{ target: firstRegion, contentRect: { width: 1600, height: 800 } } as unknown as ResizeObserverEntry],
                    {} as ResizeObserver,
                );
            });
            expect(firstWrapper.style.transform).toBe('scale(1)');
            expect(firstWrapper.style.width).toBe('1600px');
            expect(firstWrapper.style.height).toBe('800px');

            // Closing disconnects the observer.
            fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
            await waitFor(() => {
                expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            });
            expect(observers[0].disconnect).toHaveBeenCalledTimes(1);

            // Reopening registers a fresh observer on the newly mounted region and scales again.
            fireEvent.click(trigger);

            const secondRegion = await screen.findByRole('region', { name: 'Preview content' });
            const secondIframe = await screen.findByTitle('dashboard.html');
            const secondWrapper = secondIframe.parentElement as HTMLDivElement;

            await waitFor(() => {
                expect(observers).toHaveLength(2);
                expect(observers[1].observe).toHaveBeenCalledTimes(1);
                expect(observers[1].observe).toHaveBeenCalledWith(secondRegion);
            });

            // Stale dimensions from the previous open must not persist before the new observer reports.
            expect(secondWrapper.style.transform).toBe('scale(1)');

            act(() => {
                observers[1].callback(
                    [{ target: secondRegion, contentRect: { width: 720, height: 400 } } as unknown as ResizeObserverEntry],
                    {} as ResizeObserver,
                );
            });
            expect(secondWrapper.style.transform).toBe('scale(0.5)');
            expect(secondWrapper.style.width).toBe('1440px');
            expect(secondWrapper.style.height).toBe('800px');

            fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
            await waitFor(() => {
                expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            });
            expect(observers[1].disconnect).toHaveBeenCalledTimes(1);
        } finally {
            vi.stubGlobal('ResizeObserver', DefaultMockResizeObserver);
        }
    });

    it('forwards drill_down only from the active preview iframe and enforces dashboardTarget nonce when present', async () => {
        const received: unknown[] = [];
        const Subscriber: React.FC = () => {
            const { subscribePreviewMessage } = usePreview();
            useEffect(() => subscribePreviewMessage((message) => received.push(message)), [subscribePreviewMessage]);
            return null;
        };

        const dashboardHtml = `<html><script>window.__DATA_AGENT_DASHBOARD__=${JSON.stringify({ spec: {}, nonce: 'nonce-123' })};</script><body><h1>Dashboard</h1></body></html>`;
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response(dashboardHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
        );

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <Subscriber />
                    <PreviewOpener
                        url="/api/workspace/download?path=session-1%2Fdashboards%2Fsales.html"
                        title="sales.html"
                        fileType="html"
                    />
                    <GlobalPreviewModal />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const iframe = await screen.findByTitle('sales.html') as HTMLIFrameElement;
        await waitFor(() => {
            expect(iframe.getAttribute('srcdoc')).toContain('nonce-123');
        });
        const iframeWindow = {} as Window;
        const foreignWindow = {} as Window;
        Object.defineProperty(iframe, 'contentWindow', { value: iframeWindow, configurable: true });

        // 1. Untrusted source must be rejected even with matching nonce.
        fireEvent(window, new MessageEvent('message', {
            source: foreignWindow,
            data: { type: 'drill_down', nonce: 'nonce-123', chartTitle: 'Sales', value: 'East', dimension: 'Region' },
        }));

        // 2. Active iframe with missing or mismatched nonce must be rejected for nonce-protected dashboards.
        fireEvent(window, new MessageEvent('message', {
            source: iframeWindow,
            data: { type: 'drill_down', chartTitle: 'Sales', value: 'East', dimension: 'Region' },
        }));
        fireEvent(window, new MessageEvent('message', {
            source: iframeWindow,
            data: { type: 'drill_down', nonce: 'wrong-nonce', chartTitle: 'Sales', value: 'East', dimension: 'Region' },
        }));

        // 3. Malformed payloads must be ignored without throwing.
        fireEvent(window, new MessageEvent('message', { source: iframeWindow, data: null }));
        fireEvent(window, new MessageEvent('message', { source: iframeWindow, data: 'drill_down' }));
        fireEvent(window, new MessageEvent('message', { source: iframeWindow, data: ['drill_down'] }));

        expect(received).toHaveLength(0);

        // 4. Active iframe with matching nonce must be forwarded.
        fireEvent(window, new MessageEvent('message', {
            source: iframeWindow,
            data: { type: 'drill_down', nonce: 'nonce-123', chartTitle: 'Sales', value: 'East', dimension: 'Region' },
        }));

        expect(received).toEqual([
            { type: 'drill_down', nonce: 'nonce-123', chartTitle: 'Sales', value: 'East', dimension: 'Region' },
        ]);
    });

    it('forwards drill_down from non-dashboard HTML preview iframe without requiring a dashboard nonce', async () => {
        const received: unknown[] = [];
        const Subscriber: React.FC = () => {
            const { subscribePreviewMessage } = usePreview();
            useEffect(() => subscribePreviewMessage((message) => received.push(message)), [subscribePreviewMessage]);
            return null;
        };

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('<html><body><h1>Report</h1></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
        );

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <Subscriber />
                    <PreviewOpener url="/api/files/report.html" title="report.html" fileType="html" />
                    <GlobalPreviewModal />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const iframe = await screen.findByTitle('report.html') as HTMLIFrameElement;
        const iframeWindow = {} as Window;
        Object.defineProperty(iframe, 'contentWindow', { value: iframeWindow, configurable: true });

        fireEvent(window, new MessageEvent('message', {
            source: iframeWindow,
            data: { type: 'navigate_back', targetLevel: 'Overview' },
        }));

        expect(received).toEqual([{ type: 'navigate_back', targetLevel: 'Overview' }]);
    });
});

describe('GlobalPreviewModal security isolation', () => {
    beforeEach(() => {
        localStorage.setItem('app_language', 'en');
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders HTML inside a sandboxed srcDoc iframe and downloads instead of window.open on external action', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('<!doctype html><html><body><h1>Report</h1></body></html>', {
                status: 200,
                headers: {
                    'content-type': 'text/html; charset=utf-8',
                    'content-disposition': 'attachment; filename="report.html"',
                    'content-security-policy': "sandbox; default-src 'none'",
                    'x-content-type-options': 'nosniff',
                },
            }),
        );
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        renderModal('/api/workspace/download?path=session-1%2Freport.html', 'report.html', 'html');

        await waitFor(() => {
            const iframe = screen.getByTitle('report.html');
            expect(iframe.tagName).toBe('IFRAME');
            expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-downloads allow-forms allow-popups');
            expect(iframe.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
        });

        fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }));

        expect(openSpy).not.toHaveBeenCalled();
        expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it('renders SVG via <img> and downloads instead of window.open on external action', async () => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        renderModal('/api/workspace/download?path=session-1%2Fchart.svg', 'chart.svg', 'svg');

        const img = await screen.findByAltText('chart.svg');
        expect(img.tagName).toBe('IMG');
        expect(img.getAttribute('src')).toBe('/api/workspace/download?path=session-1%2Fchart.svg');

        fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }));

        expect(openSpy).not.toHaveBeenCalled();
        expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps window.open for non-active image previews like PNG', async () => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

        renderModal('/api/workspace/download?path=session-1%2Fchart.png', 'chart.png', 'png');

        const externalButton = await screen.findByRole('button', { name: 'Open in browser' });
        fireEvent.click(externalButton);

        expect(openSpy).toHaveBeenCalledWith(
            '/api/workspace/download?path=session-1%2Fchart.png',
            '_blank',
            'noopener,noreferrer',
        );
    });
});
