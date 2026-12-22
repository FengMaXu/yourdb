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
