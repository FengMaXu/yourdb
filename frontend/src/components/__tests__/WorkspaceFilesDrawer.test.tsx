import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { RuntimeWorkspaceFile } from '../../api/runtime-client';

const mocks = vi.hoisted(() => ({
    files: [] as RuntimeWorkspaceFile[],
    listWorkspaceFilesViaRuntime: vi.fn(),
    deleteWorkspaceFileViaRuntime: vi.fn(),
    uploadWorkspaceFile: vi.fn(),
    openPreview: vi.fn(),
}));

vi.mock('../../api/runtime-client', () => ({
    listWorkspaceFilesViaRuntime: (...args: unknown[]) => mocks.listWorkspaceFilesViaRuntime(...args),
    deleteWorkspaceFileViaRuntime: (...args: unknown[]) => mocks.deleteWorkspaceFileViaRuntime(...args),
}));

vi.mock('../../api/client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../api/client')>()),
    uploadWorkspaceFile: (...args: unknown[]) => mocks.uploadWorkspaceFile(...args),
}));

vi.mock('../../context/PreviewContext', () => ({
    usePreview: () => ({
        isOpen: false,
        url: null,
        title: '',
        fileType: '',
        openPreview: mocks.openPreview,
        closePreview: vi.fn(),
        emitPreviewMessage: vi.fn(),
        subscribePreviewMessage: vi.fn(() => () => undefined),
    }),
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => {
        const [attachedFiles, setAttachedFiles] = useState<string[]>(['reports/q4_sales_report.md']);
        return {
            currentSession: { id: 'session-1', taskId: 'task-1', name: 'Q4 Revenue', createdAt: '' },
            attachedFiles,
            setAttachedFiles,
            toggleAttachedFile: (filePath: string) => {
                setAttachedFiles((prev) => (prev.includes(filePath) ? prev.filter((item) => item !== filePath) : [...prev, filePath]));
            },
            isFileAttached: (filePath: string) => attachedFiles.includes(filePath),
        };
    },
}));

import WorkspaceFilesDrawer from '../WorkspaceFilesDrawer';
import { LanguageProvider } from '../../context/LanguageContext';

const renderDrawer = (onClose = vi.fn()) => {
    window.localStorage.setItem('app_language', 'en');
    return render(
        <LanguageProvider>
            <WorkspaceFilesDrawer onClose={onClose} />
        </LanguageProvider>,
    );
};

describe('WorkspaceFilesDrawer', () => {
    beforeEach(() => {
        const now = Date.now();
        mocks.files = [
            { path: 'dashboards/monthly_sales_dashboard.html', size: 49_152, modifiedAt: now - 120_000 },
            { path: 'reports/q4_sales_report.md', size: 14_336, modifiedAt: now - 300_000 },
            { path: 'output/revenue_trend.png', size: 129_024, modifiedAt: now - 480_000 },
            { path: 'data/orders_2026.csv', size: 1_258_291, modifiedAt: now - 720_000 },
            { path: 'uploaded_notes.txt', size: 2048, modifiedAt: now - 900_000 },
        ];
        mocks.listWorkspaceFilesViaRuntime.mockReset().mockImplementation(async () => [...mocks.files]);
        mocks.deleteWorkspaceFileViaRuntime.mockReset().mockImplementation(async (path: string) => {
            mocks.files = mocks.files.filter((item) => item.path !== path);
        });
        mocks.uploadWorkspaceFile.mockReset().mockImplementation(async (file: File, sessionId: string) => {
            mocks.files = [{ path: file.name, size: file.size, modifiedAt: Date.now() }, ...mocks.files];
            return { filename: file.name, session_id: sessionId, relative_path: file.name, size: file.size };
        });
        mocks.openPreview.mockReset();
    });

    it('lists session files and filters by folder category', async () => {
        renderDrawer();

        expect(await screen.findByText('monthly_sales_dashboard.html')).toBeInTheDocument();
        expect(screen.getByText('q4_sales_report.md')).toBeInTheDocument();
        expect(screen.getByText('revenue_trend.png')).toBeInTheDocument();
        expect(screen.getByText('orders_2026.csv')).toBeInTheDocument();
        expect(screen.getByText('uploaded_notes.txt')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: 'Dashboards' }));
        expect(screen.getByText('monthly_sales_dashboard.html')).toBeInTheDocument();
        expect(screen.queryByText('q4_sales_report.md')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: 'Uploads' }));
        expect(screen.getByText('uploaded_notes.txt')).toBeInTheDocument();
        expect(screen.queryByText('orders_2026.csv')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: 'All' }));
        expect(screen.getByText('orders_2026.csv')).toBeInTheDocument();
    });

    it('refreshes automatically when workspace_updated fires', async () => {
        renderDrawer();
        expect(await screen.findByText('monthly_sales_dashboard.html')).toBeInTheDocument();

        mocks.files = [
            { path: 'reports/new_brief.md', size: 1024, modifiedAt: Date.now() },
            ...mocks.files,
        ];
        window.dispatchEvent(new CustomEvent('workspace_updated'));

        expect(await screen.findByText('new_brief.md')).toBeInTheDocument();
    });

    it('opens preview, toggles attachment, uploads files, and deletes with confirmation', async () => {
        const { container } = renderDrawer();
        expect(await screen.findByText('monthly_sales_dashboard.html')).toBeInTheDocument();

        // Preview HTML dashboard
        const dashboardRow = screen.getByText('monthly_sales_dashboard.html').closest('li') as HTMLElement;
        fireEvent.click(within(dashboardRow).getByRole('button', { name: 'Preview' }));
        expect(mocks.openPreview).toHaveBeenCalledWith(
            expect.stringContaining('/api/workspace/download?path=session-1%2Fdashboards%2Fmonthly_sales_dashboard.html'),
            'monthly_sales_dashboard.html',
            'html',
        );

        // Toggle attachment on orders_2026.csv
        const csvRow = screen.getByText('orders_2026.csv').closest('li') as HTMLElement;
        const attachBtn = within(csvRow).getByRole('button', { name: 'Attach' });
        expect(attachBtn).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(attachBtn);
        expect(within(csvRow).getByRole('button', { name: 'Detach' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(csvRow).getByText('Attached')).toBeInTheDocument();

        // Upload a new file via input
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        const newFile = new File(['a,b\n1,2\n'], 'regions.csv', { type: 'text/csv' });
        fireEvent.change(input, { target: { files: [newFile] } });
        expect(await screen.findByText('regions.csv')).toBeInTheDocument();
        expect(mocks.uploadWorkspaceFile).toHaveBeenCalledWith(newFile, 'session-1');

        // Delete attached file with confirmation and ensure it disappears
        const reportRow = screen.getByText('q4_sales_report.md').closest('li') as HTMLElement;
        fireEvent.click(within(reportRow).getByRole('button', { name: 'Delete q4_sales_report.md' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

        await waitFor(() => {
            expect(mocks.deleteWorkspaceFileViaRuntime).toHaveBeenCalledWith('reports/q4_sales_report.md', 'session-1');
            expect(screen.queryByText('q4_sales_report.md')).not.toBeInTheDocument();
        });
    });
});
