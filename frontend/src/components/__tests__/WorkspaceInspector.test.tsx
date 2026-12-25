import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import AppRoot from '../../App';
import WorkspaceInspector, {
    type KnowledgeInspectorTarget,
    type WorkspaceInspectorTab,
} from '../WorkspaceInspector';
import type { SetupDrawerStep } from '../QuickSetupDrawer';
import type { RunActivity } from '../../hooks/useSession';

const mockMedia = vi.hoisted(() => ({
    narrow: false,
    overlay: false,
}));

const mockSession = vi.hoisted(() => ({
    toggleAttachedFile: vi.fn(),
    attachedFiles: ['reports/q4-revenue.csv'] as string[],
    runActivity: null as RunActivity | null,
}));

const mockReadiness = vi.hoisted(() => ({
    ready: true,
    remaining: 0,
    model: 'ready' as 'checking' | 'ready' | 'missing',
    database: 'ready' as 'checking' | 'ready' | 'missing',
    databaseLabel: 'prod_analytics_db' as string | null,
    databaseProblem: null as string | null,
    recheck: vi.fn(),
    openSettings: vi.fn(),
}));

const mockRuntime = vi.hoisted(() => ({
    listKnowledgeViaRuntime: vi.fn<() => Promise<Array<{
        path: string;
        size: number;
        modifiedAt: number;
        name?: string;
        knowledgeId?: string;
        readOnly?: boolean;
    }>>>(async () => []),
    readKnowledgeViaRuntime: vi.fn<(path: string) => Promise<string>>(async () => ''),
    saveKnowledgeViaRuntime: vi.fn<(path: string, content: string) => Promise<Record<string, unknown>>>(async () => ({})),
    listWorkspaceFilesViaRuntime: vi.fn<() => Promise<Array<Record<string, unknown>>>>(async () => []),
    deleteWorkspaceFileViaRuntime: vi.fn(async () => ({})),
    getConfigViaRuntime: vi.fn(async () => ({})),
    updateConfigViaRuntime: vi.fn(async () => ({})),
    testConfigViaRuntime: vi.fn(async () => ({ ok: true })),
    listDatabaseConnectionsViaRuntime: vi.fn(async () => []),
    createDatabaseConnectionViaRuntime: vi.fn(async () => ({})),
    testDatabaseConnectionViaRuntime: vi.fn(async () => ({ ok: true })),
    activateDatabaseConnectionViaRuntime: vi.fn(async () => ({})),
    uploadWorkspaceFilesViaRuntime: vi.fn(async () => ({ uploaded: [] })),
    fetchWorkspaceFileContentViaRuntime: vi.fn(async () => ({ content: '' })),
}));

vi.mock('../../hooks/useMediaQuery', () => ({
    NARROW_QUERY: '(max-width: 720px)',
    COMPACT_DESKTOP_QUERY: '(max-width: 1119px)',
    useMediaQuery: (query: string) => {
        if (query === '(max-width: 720px)') return mockMedia.narrow;
        if (query === '(max-width: 1119px)') return mockMedia.overlay;
        return false;
    },
}));

vi.mock('../../hooks/useAuth', () => ({
    AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useAuth: () => ({
        status: 'authenticated',
        mode: 'local',
        user: null,
        login: vi.fn(),
        logout: vi.fn(),
        refresh: vi.fn(),
    }),
}));

vi.mock('../../hooks/useReadiness', () => ({
    ReadinessProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useReadiness: () => mockReadiness,
}));

vi.mock('../../hooks/useSession', () => ({
    SessionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useSession: () => ({
        tasks: [{ id: 'task-1', name: 'Q4 Revenue Analysis' }],
        sessions: [{
            id: 'sess-8f3a-92b1',
            taskId: 'task-1',
            name: 'Regional Sales Breakdown',
            createdAt: '2026-04-01T14:30:00Z',
        }],
        currentTask: { id: 'task-1', name: 'Q4 Revenue Analysis' },
        currentSession: {
            id: 'sess-8f3a-92b1',
            taskId: 'task-1',
            name: 'Regional Sales Breakdown',
            createdAt: '2026-04-01T14:30:00Z',
        },
        currentTranscript: [
            { role: 'user', content: 'Show Q4 revenue by region' },
            { role: 'assistant', content: 'North America led with $4.2M.' },
        ],
        attachedFiles: mockSession.attachedFiles,
        setAttachedFiles: vi.fn(),
        toggleAttachedFile: mockSession.toggleAttachedFile,
        isFileAttached: vi.fn((path: string) => mockSession.attachedFiles.includes(path)),
        createTask: vi.fn(),
        createSession: vi.fn(),
        switchTask: vi.fn(),
        switchSession: vi.fn(),
        deleteTask: vi.fn(),
        deleteSession: vi.fn(),
        renameTask: vi.fn(),
        renameSession: vi.fn(),
        runActivity: mockSession.runActivity,
    }),
}));

vi.mock('../../api/runtime-client', () => ({
    getConfigViaRuntime: (...args: unknown[]) => mockRuntime.getConfigViaRuntime(...(args as [])),
    updateConfigViaRuntime: (...args: unknown[]) => mockRuntime.updateConfigViaRuntime(...(args as [])),
    testConfigViaRuntime: (...args: unknown[]) => mockRuntime.testConfigViaRuntime(...(args as [])),
    listKnowledgeViaRuntime: (...args: unknown[]) => mockRuntime.listKnowledgeViaRuntime(...(args as [])),
    readKnowledgeViaRuntime: (path: string) => mockRuntime.readKnowledgeViaRuntime(path),
    saveKnowledgeViaRuntime: (path: string, content: string) => mockRuntime.saveKnowledgeViaRuntime(path, content),
    listWorkspaceFilesViaRuntime: (...args: unknown[]) => mockRuntime.listWorkspaceFilesViaRuntime(...(args as [])),
    deleteWorkspaceFileViaRuntime: (...args: unknown[]) => mockRuntime.deleteWorkspaceFileViaRuntime(...(args as [])),
    uploadWorkspaceFilesViaRuntime: (...args: unknown[]) => mockRuntime.uploadWorkspaceFilesViaRuntime(...(args as [])),
    fetchWorkspaceFileContentViaRuntime: (...args: unknown[]) => mockRuntime.fetchWorkspaceFileContentViaRuntime(...(args as [])),
    listDatabaseConnectionsViaRuntime: (...args: unknown[]) => mockRuntime.listDatabaseConnectionsViaRuntime(...(args as [])),
    createDatabaseConnectionViaRuntime: (...args: unknown[]) => mockRuntime.createDatabaseConnectionViaRuntime(...(args as [])),
    testDatabaseConnectionViaRuntime: (...args: unknown[]) => mockRuntime.testDatabaseConnectionViaRuntime(...(args as [])),
    activateDatabaseConnectionViaRuntime: (...args: unknown[]) => mockRuntime.activateDatabaseConnectionViaRuntime(...(args as [])),
}));

vi.mock('../ChatArea', () => ({
    default: function MockChatArea({
        onToggleToolPanel,
        toolPanelToggleRef,
        isToolPanelOpen,
        onToggleFilesDrawer,
        filesDrawerToggleRef,
        isFilesDrawerOpen,
        onStartSetup,
    }: {
        onToggleToolPanel?: () => void;
        toolPanelToggleRef?: React.Ref<HTMLButtonElement>;
        isToolPanelOpen?: boolean;
        onToggleFilesDrawer?: () => void;
        filesDrawerToggleRef?: React.Ref<HTMLButtonElement>;
        isFilesDrawerOpen?: boolean;
        onStartSetup?: (step: 'model' | 'database') => void;
    }) {
        return (
            <section aria-label="Mock Chat">
                <button
                    ref={toolPanelToggleRef}
                    type="button"
                    aria-pressed={Boolean(isToolPanelOpen)}
                    onClick={onToggleToolPanel}
                >
                    Open Inspector
                </button>
                <button
                    ref={filesDrawerToggleRef}
                    type="button"
                    aria-pressed={Boolean(isFilesDrawerOpen)}
                    onClick={onToggleFilesDrawer}
                >
                    Open Files
                </button>
                <button
                    type="button"
                    onClick={() => onStartSetup?.('database')}
                >
                    Connect Database
                </button>
            </section>
        );
    },
}));

const SAMPLE_KNOWLEDGE_FILES = [
    {
        path: 'doc/metrics.md',
        size: 256,
        modifiedAt: Date.parse('2026-04-01T14:00:00Z'),
        name: 'Revenue Metrics',
        knowledgeId: 'k-01',
        readOnly: false,
    },
    {
        path: 'doc/schema.md',
        size: 512,
        modifiedAt: Date.parse('2026-04-01T14:05:00Z'),
        name: 'Core Schema',
        knowledgeId: 'k-02',
        readOnly: true,
    },
];

function ControlledInspector({
    initialTab = 'overview',
    initialKnowledgeTarget = null,
    onClose = vi.fn(),
}: {
    initialTab?: WorkspaceInspectorTab;
    initialKnowledgeTarget?: KnowledgeInspectorTarget | null;
    onClose?: () => void;
}) {
    const [tab, setTab] = React.useState<WorkspaceInspectorTab>(initialTab);
    const [setupStep, setSetupStep] = React.useState<SetupDrawerStep>('model');
    const [knowledgeTarget, setKnowledgeTarget] = React.useState<KnowledgeInspectorTarget | null>(initialKnowledgeTarget);
    const guardRef = React.useRef<((proceed: () => void) => void) | null>(null);

    const handleClose = () => {
        if (guardRef.current) {
            guardRef.current(onClose);
        } else {
            onClose();
        }
    };

    return (
        <LanguageProvider>
            <WorkspaceInspector
                activeTab={tab}
                onTabChange={setTab}
                onClose={handleClose}
                tools={[]}
                toolFocusTarget={null}
                setupStep={setupStep}
                onSetupStepChange={setSetupStep}
                knowledgeTarget={knowledgeTarget}
                onSelectKnowledgeTarget={setKnowledgeTarget}
                closeGuardRef={guardRef}
            />
        </LanguageProvider>
    );
}

describe('WorkspaceInspector', () => {
    beforeEach(() => {
        localStorage.setItem('app_language', 'en');
        mockMedia.narrow = false;
        mockMedia.overlay = false;
        mockSession.toggleAttachedFile.mockReset();
        mockSession.attachedFiles = ['reports/q4-revenue.csv'];
        mockSession.runActivity = null;
        mockReadiness.ready = true;
        mockReadiness.remaining = 0;
        mockReadiness.model = 'ready';
        mockReadiness.database = 'ready';
        mockReadiness.databaseLabel = 'prod_analytics_db';
        mockReadiness.databaseProblem = null;
        mockRuntime.listKnowledgeViaRuntime.mockResolvedValue(SAMPLE_KNOWLEDGE_FILES);
        mockRuntime.readKnowledgeViaRuntime.mockImplementation(async (path: string) => {
            if (path === 'doc/schema.md') {
                return '# Core Schema\nRead-only schema reference.';
            }
            return '# Revenue Metrics\nARR = MRR * 12';
        });
        mockRuntime.saveKnowledgeViaRuntime.mockResolvedValue({});
        mockRuntime.listWorkspaceFilesViaRuntime.mockResolvedValue([
            {
                name: 'revenue.csv',
                path: 'reports/revenue.csv',
                relative_path: 'reports/revenue.csv',
                category: 'outputs',
                size: 1024,
                modified_at: '2026-04-01T15:00:00Z',
            },
        ]);
    });

    afterEach(() => {
        localStorage.removeItem('app_language');
        vi.clearAllMocks();
    });

    it('renders all 5 underline tabs inside one h-14 header shell and displays Overview metadata', async () => {
        render(<ControlledInspector initialTab="overview" />);

        const aside = screen.getByRole('complementary', { name: 'Session Inspector' });
        const header = aside.querySelector('header');
        expect(header).not.toBeNull();
        expect(header?.className).toContain('h-14');

        // Single close button in header with size-8
        const closeButton = within(aside).getByRole('button', { name: 'Close' });
        expect(closeButton.className).toContain('size-8');

        // All 5 underline tabs present in one tablist
        const tablist = within(aside).getByRole('tablist');
        const tabs = within(tablist).getAllByRole('tab');
        expect(tabs.map((el) => el.textContent)).toEqual(['Overview', 'Trace', 'Files', 'Context', 'Setup']);

        // Overview metadata from useSession + useReadiness
        expect(screen.getByText('Q4 Revenue Analysis')).toBeInTheDocument();
        expect(screen.getByText('Regional Sales Breakdown')).toBeInTheDocument();
        expect(screen.getByText('sess-8f3a-92b1')).toBeInTheDocument();
        expect(screen.getByText('prod_analytics_db')).toBeInTheDocument();
        expect(screen.getByText('Ready')).toBeInTheDocument();
        expect(screen.getByText('Idle')).toBeInTheDocument();

        // Workspace output file count loaded via existing runtime client
        await waitFor(() => {
            expect(screen.getByText('1 files')).toBeInTheDocument();
        });
        expect(screen.getByText('1 attached')).toBeInTheDocument();
    });

    it('displays Running status in Overview tab only when runActivity is started for the active session', () => {
        mockSession.runActivity = {
            sessionId: 'sess-8f3a-92b1',
            phase: 'started',
            seq: 1,
        };

        const { unmount } = render(<ControlledInspector initialTab="overview" />);
        const runningStatus = screen.getByText('Running');
        expect(runningStatus).toBeInTheDocument();
        expect(runningStatus.className).toContain('text-brand');
        unmount();

        // Finished run for the same session returns to Idle
        mockSession.runActivity = {
            sessionId: 'sess-8f3a-92b1',
            phase: 'finished',
            seq: 2,
        };
        const { unmount: unmountFinished } = render(<ControlledInspector initialTab="overview" />);
        expect(screen.getByText('Idle')).toBeInTheDocument();
        expect(screen.queryByText('Running')).not.toBeInTheDocument();
        unmountFinished();

        // Started run for a different session keeps current session Idle
        mockSession.runActivity = {
            sessionId: 'sess-other-0000',
            phase: 'started',
            seq: 3,
        };
        render(<ControlledInspector initialTab="overview" />);
        expect(screen.getByText('Idle')).toBeInTheDocument();
        expect(screen.queryByText('Running')).not.toBeInTheDocument();
    });

    it('shows attached files, enforces read-only guard, and saves editable knowledge in Context tab', async () => {
        render(<ControlledInspector initialTab="context" />);

        // Attached file with detach button
        expect(screen.getByText('q4-revenue.csv')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Detach' }));
        expect(mockSession.toggleAttachedFile).toHaveBeenCalledWith('reports/q4-revenue.csv');

        // Knowledge files list loads
        await waitFor(() => {
            expect(screen.getByText(/Revenue Metrics/)).toBeInTheDocument();
        });

        // Read-only knowledge document cannot be edited
        fireEvent.click(screen.getByText(/Core Schema/));
        await waitFor(() => {
            expect(screen.getByText('Read-only schema reference.')).toBeInTheDocument();
        });
        expect(screen.getByText('Read-only')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit file' })).not.toBeInTheDocument();

        // Return to list and open editable knowledge doc
        fireEvent.click(screen.getByRole('button', { name: 'All documents' }));
        fireEvent.click(screen.getByText(/Revenue Metrics/));
        await waitFor(() => {
            expect(screen.getByText('ARR = MRR * 12')).toBeInTheDocument();
        });

        // Edit and save
        fireEvent.click(screen.getByRole('button', { name: 'Edit file' }));
        const editor = screen.getByRole('textbox');
        fireEvent.change(editor, { target: { value: '# Revenue Metrics\nARR = MRR * 12 (updated)' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save file' }));

        await waitFor(() => {
            expect(mockRuntime.saveKnowledgeViaRuntime).toHaveBeenCalledWith(
                'doc/metrics.md',
                '# Revenue Metrics\nARR = MRR * 12 (updated)',
            );
        });
    });

    it('protects unsaved Context edits when switching tabs or closing', async () => {
        const onClose = vi.fn();
        render(<ControlledInspector initialTab="context" onClose={onClose} />);

        await waitFor(() => {
            expect(screen.getByText(/Revenue Metrics/)).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText(/Revenue Metrics/));
        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'Edit file' })).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Edit file' }));
        const editor = screen.getByRole('textbox');
        fireEvent.change(editor, { target: { value: 'Unsaved draft content' } });

        // Attempting to switch to Overview triggers unsaved-changes dialog
        fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
        expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();

        // Staying keeps Context editor active
        fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
        expect(screen.getByDisplayValue('Unsaved draft content')).toBeInTheDocument();

        // Closing and discarding proceeds
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('routes Sidebar knowledge clicks to Context tab without z-[2000] modal and supports desktop resize for Setup', async () => {
        render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        // Expand Knowledge section in Sidebar and wait for knowledge list to render
        fireEvent.click(await screen.findByRole('button', { name: 'Knowledge' }));
        await waitFor(() => {
            expect(screen.getByText('Revenue Metrics')).toBeInTheDocument();
        });

        // Clicking knowledge file in Sidebar opens WorkspaceInspector on Context tab (no centered modal)
        fireEvent.click(screen.getByText('Revenue Metrics'));

        const inspector = await screen.findByRole('complementary', { name: 'Session Inspector' });
        expect(within(inspector).getByRole('tab', { name: 'Context' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        // Desktop viewport (>= 1120px) renders vertical resize separator
        expect(screen.getByRole('separator')).toBeInTheDocument();

        // Switching to Setup keeps the same docked shell + resize separator
        fireEvent.click(within(inspector).getByRole('tab', { name: 'Setup' }));
        expect(within(inspector).getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('separator')).toBeInTheDocument();
    });

    it('renders Setup as an overlay drawer without squeezing chat at tablet widths (721px-1119px)', async () => {
        mockMedia.narrow = false;
        mockMedia.overlay = true;

        render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        // Open Setup from ChatArea trigger
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Database' }));

        const inspector = await screen.findByRole('complementary', { name: 'Session Inspector' });
        expect(within(inspector).getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true');
        expect(inspector.className).toContain('max-[1119px]:absolute');
        expect(inspector.className).toContain('max-[1119px]:z-drawer');

        // Desktop resize separator is NOT mounted in overlay mode
        expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    });

    it('expands full width and returns focus to trigger on close at mobile widths (<= 720px)', async () => {
        mockMedia.narrow = true;
        mockMedia.overlay = true;

        render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        const trigger = await screen.findByRole('button', { name: 'Open Inspector' });
        trigger.focus();
        fireEvent.click(trigger);

        const inspector = await screen.findByRole('complementary', { name: 'Session Inspector' });
        expect(inspector.className).toContain('max-[720px]:w-full');

        fireEvent.click(within(inspector).getByRole('button', { name: 'Close' }));

        await waitFor(() => {
            expect(screen.queryByRole('complementary', { name: 'Session Inspector' })).not.toBeInTheDocument();
        });
        await waitFor(() => {
            expect(document.activeElement).toBe(trigger);
        });
    });
});
