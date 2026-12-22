import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type { RuntimeWorkspaceFile } from '../../api/runtime-client';

const mocks = vi.hoisted(() => ({
    currentSession: { id: 'session-1', taskId: 'task-1', name: 'Q4 Revenue', createdAt: '' },
    attachedFilesBySession: { 'session-1': ['reports/q4_sales_report.md'] } as Record<string, string[]>,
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
        const [, forceUpdate] = useState(0);
        const sessionId = mocks.currentSession.id;
        const attachedFiles = mocks.attachedFilesBySession[sessionId] || [];
        const setAttachedFiles = (
            files: string[] | ((prev: string[]) => string[]),
            targetSessionId?: string,
        ) => {
            const resolvedSessionId = targetSessionId ?? mocks.currentSession.id;
            const current = mocks.attachedFilesBySession[resolvedSessionId] || [];
            const next = typeof files === 'function' ? files(current) : files;
            mocks.attachedFilesBySession[resolvedSessionId] = Array.from(new Set(next));
            forceUpdate((count) => count + 1);
        };
        return {
            currentSession: mocks.currentSession,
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
        mocks.currentSession = { id: 'session-1', taskId: 'task-1', name: 'Q4 Revenue', createdAt: '' };
        mocks.attachedFilesBySession = { 'session-1': ['reports/q4_sales_report.md'] };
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

    it('clears stale files and pending delete dialog immediately when switching sessions while the new session list is delayed', async () => {
        const now = Date.now();
        const sessionAFiles: RuntimeWorkspaceFile[] = [
            { path: 'reports/shared.md', size: 1024, modifiedAt: now - 60_000 },
            { path: 'session_a_only.txt', size: 512, modifiedAt: now - 120_000 },
        ];
        const sessionBFiles: RuntimeWorkspaceFile[] = [
            { path: 'reports/shared.md', size: 2048, modifiedAt: now - 30_000 },
            { path: 'session_b_only.csv', size: 4096, modifiedAt: now - 45_000 },
        ];

        let resolveSessionB!: (files: RuntimeWorkspaceFile[]) => void;
        const sessionBPromise = new Promise<RuntimeWorkspaceFile[]>((resolve) => {
            resolveSessionB = resolve;
        });

        mocks.currentSession = { id: 'session-a', taskId: 'task-1', name: 'Session A', createdAt: '' };
        mocks.listWorkspaceFilesViaRuntime.mockImplementation(async (sessionId: string) => {
            if (sessionId === 'session-a') return [...sessionAFiles];
            if (sessionId === 'session-b') return sessionBPromise;
            return [];
        });
        mocks.deleteWorkspaceFileViaRuntime.mockReset().mockResolvedValue(undefined);

        const onClose = vi.fn();
        const { rerender } = renderDrawer(onClose);

        // Session A files load and are visible
        expect(await screen.findByText('shared.md')).toBeInTheDocument();
        expect(screen.getByText('session_a_only.txt')).toBeInTheDocument();

        // Open delete confirmation for session A's shared.md
        const sharedRowA = screen.getByText('shared.md').closest('li') as HTMLElement;
        fireEvent.click(within(sharedRowA).getByRole('button', { name: 'Delete shared.md' }));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();

        // Switch to session B while session B's list request is still pending
        mocks.currentSession = { id: 'session-b', taskId: 'task-1', name: 'Session B', createdAt: '' };
        rerender(
            <LanguageProvider>
                <WorkspaceFilesDrawer onClose={onClose} />
            </LanguageProvider>,
        );

        // Session A's files and delete dialog must disappear immediately so nothing can be deleted under session B's ID
        expect(screen.queryByText('shared.md')).not.toBeInTheDocument();
        expect(screen.queryByText('session_a_only.txt')).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByText('Loading…')).toBeInTheDocument();
        expect(mocks.deleteWorkspaceFileViaRuntime).not.toHaveBeenCalled();

        // Once session B's delayed list resolves, session B's files appear and delete uses session-b
        resolveSessionB([...sessionBFiles]);
        expect(await screen.findByText('session_b_only.csv')).toBeInTheDocument();
        expect(screen.getByText('shared.md')).toBeInTheDocument();
        expect(screen.queryByText('session_a_only.txt')).not.toBeInTheDocument();

        const sharedRowB = screen.getByText('shared.md').closest('li') as HTMLElement;
        fireEvent.click(within(sharedRowB).getByRole('button', { name: 'Delete shared.md' }));
        const dialogB = await screen.findByRole('dialog');
        fireEvent.click(within(dialogB).getByRole('button', { name: 'Delete' }));

        await waitFor(() => {
            expect(mocks.deleteWorkspaceFileViaRuntime).toHaveBeenCalledTimes(1);
            expect(mocks.deleteWorkspaceFileViaRuntime).toHaveBeenCalledWith('reports/shared.md', 'session-b');
        });
    });

    it('ignores delayed list responses from a previous session after switching back', async () => {
        const now = Date.now();
        let resolveSessionB!: (files: RuntimeWorkspaceFile[]) => void;
        const sessionBPromise = new Promise<RuntimeWorkspaceFile[]>((resolve) => {
            resolveSessionB = resolve;
        });

        mocks.currentSession = { id: 'session-a', taskId: 'task-1', name: 'Session A', createdAt: '' };
        mocks.listWorkspaceFilesViaRuntime.mockImplementation(async (sessionId: string) => {
            if (sessionId === 'session-a') {
                return [{ path: 'session_a_file.md', size: 128, modifiedAt: now }];
            }
            if (sessionId === 'session-b') {
                return sessionBPromise;
            }
            return [];
        });

        const onClose = vi.fn();
        const { rerender } = renderDrawer(onClose);
        expect(await screen.findByText('session_a_file.md')).toBeInTheDocument();

        // Switch A -> B (B is delayed)
        mocks.currentSession = { id: 'session-b', taskId: 'task-1', name: 'Session B', createdAt: '' };
        rerender(
            <LanguageProvider>
                <WorkspaceFilesDrawer onClose={onClose} />
            </LanguageProvider>,
        );
        expect(screen.queryByText('session_a_file.md')).not.toBeInTheDocument();

        // Switch B -> A before B resolves
        mocks.currentSession = { id: 'session-a', taskId: 'task-1', name: 'Session A', createdAt: '' };
        rerender(
            <LanguageProvider>
                <WorkspaceFilesDrawer onClose={onClose} />
            </LanguageProvider>,
        );
        expect(await screen.findByText('session_a_file.md')).toBeInTheDocument();

        // Stale response for session B resolves late -> must be ignored
        resolveSessionB([{ path: 'stale_session_b_file.csv', size: 256, modifiedAt: now }]);
        await waitFor(() => {
            expect(screen.getByText('session_a_file.md')).toBeInTheDocument();
        });
        expect(screen.queryByText('stale_session_b_file.csv')).not.toBeInTheDocument();
    });

    it('removes the deleted path from the original session attachments when delete succeeds after switching sessions', async () => {
        const now = Date.now();
        const sessionAFiles: RuntimeWorkspaceFile[] = [
            { path: 'reports/shared.md', size: 1024, modifiedAt: now - 60_000 },
            { path: 'notes_a.txt', size: 512, modifiedAt: now - 120_000 },
        ];
        const sessionBFiles: RuntimeWorkspaceFile[] = [
            { path: 'reports/shared.md', size: 2048, modifiedAt: now - 30_000 },
            { path: 'session_b_only.csv', size: 4096, modifiedAt: now - 45_000 },
        ];

        let resolveDeleteA!: () => void;
        const deleteAPromise = new Promise<void>((resolve) => {
            resolveDeleteA = resolve;
        });

        mocks.currentSession = { id: 'session-a', taskId: 'task-1', name: 'Session A', createdAt: '' };
        mocks.attachedFilesBySession = {
            'session-a': ['reports/shared.md', 'notes_a.txt'],
            'session-b': ['reports/shared.md'],
        };
        mocks.listWorkspaceFilesViaRuntime.mockImplementation(async (sessionId: string) => {
            if (sessionId === 'session-a') return [...sessionAFiles];
            if (sessionId === 'session-b') return [...sessionBFiles];
            return [];
        });
        mocks.deleteWorkspaceFileViaRuntime.mockReset().mockImplementation(async (path: string, sessionId: string) => {
            if (sessionId === 'session-a' && path === 'reports/shared.md') {
                await deleteAPromise;
            }
        });

        const onClose = vi.fn();
        const { rerender } = renderDrawer(onClose);

        // Session A loads with shared.md attached
        const sharedRowA = (await screen.findByText('shared.md')).closest('li') as HTMLElement;
        expect(within(sharedRowA).getByText('Attached')).toBeInTheDocument();

        // Confirm deletion of shared.md in session A (request stays in flight)
        fireEvent.click(within(sharedRowA).getByRole('button', { name: 'Delete shared.md' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
        expect(mocks.deleteWorkspaceFileViaRuntime).toHaveBeenCalledWith('reports/shared.md', 'session-a');

        // Switch to session B before session A's delete finishes
        mocks.currentSession = { id: 'session-b', taskId: 'task-1', name: 'Session B', createdAt: '' };
        rerender(
            <LanguageProvider>
                <WorkspaceFilesDrawer onClose={onClose} />
            </LanguageProvider>,
        );

        expect(await screen.findByText('session_b_only.csv')).toBeInTheDocument();
        const sharedRowB = screen.getByText('shared.md').closest('li') as HTMLElement;
        expect(within(sharedRowB).getByText('Attached')).toBeInTheDocument();

        // Simulate session A's delete request completing late while user is on session B
        const listCallsBeforeResolve = mocks.listWorkspaceFilesViaRuntime.mock.calls.length;
        resolveDeleteA();

        await waitFor(() => {
            expect(mocks.attachedFilesBySession['session-a']).toEqual(['notes_a.txt']);
        });
        // Session B's attachment with the same path and UI state must remain intact
        expect(mocks.attachedFilesBySession['session-b']).toEqual(['reports/shared.md']);
        expect(within(sharedRowB).getByText('Attached')).toBeInTheDocument();
        expect(mocks.listWorkspaceFilesViaRuntime).toHaveBeenCalledTimes(listCallsBeforeResolve);

        // Switching back to session A reflects the cleaned-up attachment list
        mocks.currentSession = { id: 'session-a', taskId: 'task-1', name: 'Session A', createdAt: '' };
        rerender(
            <LanguageProvider>
                <WorkspaceFilesDrawer onClose={onClose} />
            </LanguageProvider>,
        );

        const notesRowA = (await screen.findByText('notes_a.txt')).closest('li') as HTMLElement;
        expect(within(notesRowA).getByText('Attached')).toBeInTheDocument();
        const sharedRowAReturn = screen.getByText('shared.md').closest('li') as HTMLElement;
        expect(within(sharedRowAReturn).queryByText('Attached')).not.toBeInTheDocument();
    });
});
