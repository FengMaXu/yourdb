import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider, usePreview } from '../../context/PreviewContext';
import GlobalPreviewModal from './GlobalPreviewModal';

const OpenOnMount: React.FC<{ url: string; title: string; fileType: string }> = ({ url, title, fileType }) => {
    const { openPreview } = usePreview();
    useEffect(() => {
        openPreview(url, title, fileType);
    }, [fileType, openPreview, title, url]);
    return null;
};

function renderPreview(url: string, title: string, fileType: string) {
    return render(
        <LanguageProvider>
            <PreviewProvider>
                <OpenOnMount url={url} title={title} fileType={fileType} />
                <GlobalPreviewModal />
            </PreviewProvider>
        </LanguageProvider>,
    );
}

describe('GlobalPreviewModal security isolation', () => {
    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', class {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        Object.defineProperty(window, 'matchMedia', {
            writable: true,
            value: vi.fn().mockImplementation((query: string) => ({
                matches: false,
                media: query,
                onchange: null,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                addListener: vi.fn(),
                removeListener: vi.fn(),
                dispatchEvent: vi.fn(),
            })),
        });
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('renders HTML inside a sandboxed srcDoc iframe and downloads instead of window.open on external action', async () => {
        const fetchMock = vi.fn(async () => new Response('<!doctype html><html><body><h1>Report</h1></body></html>', {
            status: 200,
            headers: {
                'content-type': 'text/html; charset=utf-8',
                'content-disposition': 'attachment; filename="report.html"',
                'content-security-policy': "sandbox; default-src 'none'",
                'x-content-type-options': 'nosniff',
            },
        }));
        vi.stubGlobal('fetch', fetchMock);
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        renderPreview('/api/workspace/download?path=session-1%2Freport.html', 'report.html', 'html');

        await waitFor(() => {
            const iframe = screen.getByTitle('report.html');
            expect(iframe.tagName).toBe('IFRAME');
            expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-downloads allow-forms allow-popups');
            expect(iframe.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
        });

        const externalButton = screen.getAllByRole('button')[0];
        fireEvent.click(externalButton);

        expect(openSpy).not.toHaveBeenCalled();
        expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it('renders SVG via <img> and downloads instead of window.open on external action', () => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

        renderPreview('/api/workspace/download?path=session-1%2Fchart.svg', 'chart.svg', 'svg');

        const img = screen.getByAltText('chart.svg');
        expect(img.tagName).toBe('IMG');
        expect(img.getAttribute('src')).toBe('/api/workspace/download?path=session-1%2Fchart.svg');

        const externalButton = screen.getAllByRole('button')[0];
        fireEvent.click(externalButton);

        expect(openSpy).not.toHaveBeenCalled();
        expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps window.open for non-active image previews like PNG', () => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

        renderPreview('/api/workspace/download?path=session-1%2Fchart.png', 'chart.png', 'png');

        const externalButton = screen.getAllByRole('button')[0];
        fireEvent.click(externalButton);

        expect(openSpy).toHaveBeenCalledWith(
            '/api/workspace/download?path=session-1%2Fchart.png',
            '_blank',
            'noopener,noreferrer',
        );
    });
});
