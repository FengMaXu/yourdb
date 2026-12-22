import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';

const sessionState = vi.hoisted(() => ({
    currentTask: { id: 'task-1', name: 'Task 1' } as { id: string; name: string } | null,
    currentSession: { id: 'session-1', taskId: 'task-1', name: 'Session 1' } as { id: string; taskId: string; name: string } | null,
    loadError: null as string | null,
}));

vi.mock('../../hooks/useAuth', () => ({
    AuthProvider: ({ children }: { children: React.ReactNode }) => children,
    useAuth: () => ({
        status: 'authenticated' as const,
        user: { id: 'local', username: 'local', display_name: 'Local User' },
        registrationOpen: false,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
    }),
}));

vi.mock('../../hooks/useSession', () => ({
    SessionProvider: ({ children }: { children: React.ReactNode }) => children,
    useSession: () => ({
        tasks: sessionState.currentTask ? [sessionState.currentTask] : [],
        sessions: sessionState.currentSession ? [sessionState.currentSession] : [],
        currentTask: sessionState.currentTask,
        currentSession: sessionState.currentSession,
        currentTranscript: [],
        attachedFiles: [],
        loadError: sessionState.loadError,
        retryLoad: vi.fn(),
        setAttachedFiles: vi.fn(),
        clearAttachedFiles: vi.fn(),
        setCurrentTranscript: vi.fn(),
        createTask: vi.fn(),
        createSession: vi.fn(),
        switchTask: vi.fn(),
        switchSession: vi.fn(),
        deleteTask: vi.fn(),
        deleteSession: vi.fn(),
        updateTaskName: vi.fn(),
        updateSessionName: vi.fn(),
    }),
}));

vi.mock('../../api/runtime-client', () => ({
    getConfigViaRuntime: vi.fn(async () => ({
        llm: {
            active_profile: 'default',
            profiles: [{ id: 'default', name: 'Default', provider: 'openai', model: 'gpt-4o', api_key: 'sk-test' }],
        },
        database: { host: 'localhost', database: 'demo' },
        python: { mode: 'auto', path: '' },
    })),
    saveConfigViaRuntime: vi.fn(async () => undefined),
    testLlmConnectionViaRuntime: vi.fn(async () => ({ success: true })),
    testDatabaseConnectionViaRuntime: vi.fn(async () => ({ success: true })),
    testDbViaRuntime: vi.fn(async () => ({ success: true })),
    testPythonRuntimeViaRuntime: vi.fn(async () => ({ success: true })),
    getTranscriptViaRuntime: vi.fn(async () => []),
    getSessionStateViaRuntime: vi.fn(async () => ({
        messages: [],
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getSessionRunStateViaRuntime: vi.fn(async () => ({
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    listKnowledgeViaRuntime: vi.fn(async () => []),
    readKnowledgeViaRuntime: vi.fn(async () => ''),
    saveKnowledgeViaRuntime: vi.fn(async () => undefined),
    getMcpConfigViaRuntime: vi.fn(async () => ({ servers: [] })),
    getMcpServersViaRuntime: vi.fn(async () => []),
    saveMcpConfigViaRuntime: vi.fn(async () => undefined),
    testMcpServerViaRuntime: vi.fn(async () => ({ success: true })),
    restartMcpServerViaRuntime: vi.fn(async () => undefined),
    listSkillsViaRuntime: vi.fn(async () => []),
    answerClarificationViaRuntime: vi.fn(),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
}));

vi.mock('../../api/chat-events', () => ({
    attachRunViaRuntime: vi.fn(),
    sendChatViaRuntime: vi.fn(),
}));

import AppRoot from '../../App';
import LandingPage from '../landing/LandingPage';
import { LanguageProvider } from '../../context/LanguageContext';

const LANDMARK_AXE_RULES = [
    'bypass',
    'landmark-one-main',
    'landmark-no-duplicate-main',
    'landmark-main-is-top-level',
    'landmark-banner-is-top-level',
    'landmark-contentinfo-is-top-level',
    'region',
];

async function runLandmarkAxe(container: HTMLElement) {
    const results = await axe.run(container, {
        runOnly: { type: 'rule', values: LANDMARK_AXE_RULES },
    });
    return results.violations;
}

describe('Workspace shell and landing page landmarks', () => {
    beforeEach(() => {
        sessionState.currentTask = { id: 'task-1', name: 'Task 1' };
        sessionState.currentSession = { id: 'session-1', taskId: 'task-1', name: 'Session 1' };
        sessionState.loadError = null;
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('hoists a single focusable #main-content landmark across Chat, Settings, and Advanced tabs', async () => {
        const { container } = render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        const assertSingleMainAndSkipFocus = (main: HTMLElement, skipLink: HTMLAnchorElement) => {
            expect(screen.getAllByRole('main')).toHaveLength(1);
            expect(container.querySelectorAll('main')).toHaveLength(1);
            expect(container.querySelectorAll('#main-content')).toHaveLength(1);
            expect(main).toBeVisible();
            skipLink.focus();
            expect(skipLink).toHaveFocus();
            fireEvent.click(skipLink);
            expect(main).toHaveFocus();
        };

        // Wait for startup check to finish and AppShell to render
        const main = await screen.findByRole('main');
        expect(main).toHaveAttribute('id', 'main-content');
        expect(main).toHaveAttribute('tabindex', '-1');

        // Sidebar navigation stays outside <main>
        const sidebarNav = container.querySelector('nav#workspace-sidebar');
        expect(sidebarNav).toBeInTheDocument();
        expect(main.contains(sidebarNav)).toBe(false);

        // SkipLink targets #main-content and clicking it actually focuses <main>
        const skipLink = container.querySelector('a[href="#main-content"]') as HTMLAnchorElement | null;
        expect(skipLink).toBeInTheDocument();
        assertSingleMainAndSkipFocus(main, skipLink!);

        // Chat view renders <section aria-labelledby="chat-page-title"> inside <main>
        const chatSection = main.querySelector('section[aria-labelledby="chat-page-title"]');
        expect(chatSection).toBeInTheDocument();
        expect(await runLandmarkAxe(container)).toEqual([]);

        // Switch to Settings -> Model view via Sidebar
        fireEvent.click(screen.getByRole('button', { name: '设置' }));
        fireEvent.click(await screen.findByRole('button', { name: '模型' }));

        await waitFor(() => {
            expect(main.querySelector('section[aria-labelledby="settings-page-title"]')).toBeInTheDocument();
        });
        // Chat stays mounted inside a hidden container while Settings is active
        expect(chatSection?.closest('[hidden]')).toBeInTheDocument();
        assertSingleMainAndSkipFocus(main, skipLink!);
        expect(await runLandmarkAxe(container)).toEqual([]);

        // Switch to Settings -> Advanced view via Sidebar (MCP / Environment / Skills tabs)
        fireEvent.click(screen.getByRole('button', { name: '高级' }));

        const mcpTab = await screen.findByRole('tab', { name: 'MCP' });
        const envTab = screen.getByRole('tab', { name: '环境' });
        const skillsTab = screen.getByRole('tab', { name: 'Skills' });
        expect(mcpTab).toHaveAttribute('aria-selected', 'true');
        expect(chatSection?.closest('[hidden]')).toBeInTheDocument();
        assertSingleMainAndSkipFocus(main, skipLink!);
        expect(await runLandmarkAxe(container)).toEqual([]);

        // Switch Advanced tab to Environment
        fireEvent.click(envTab);
        await waitFor(() => {
            expect(envTab).toHaveAttribute('aria-selected', 'true');
        });
        expect(chatSection?.closest('[hidden]')).toBeInTheDocument();
        assertSingleMainAndSkipFocus(main, skipLink!);
        expect(await runLandmarkAxe(container)).toEqual([]);

        // Switch Advanced tab to Skills
        fireEvent.click(skillsTab);
        await waitFor(() => {
            expect(skillsTab).toHaveAttribute('aria-selected', 'true');
        });
        expect(chatSection?.closest('[hidden]')).toBeInTheDocument();
        assertSingleMainAndSkipFocus(main, skipLink!);
        expect(await runLandmarkAxe(container)).toEqual([]);
    });

    it('renders empty ChatArea fallback and error recovery as a section without duplicate main landmarks', async () => {
        sessionState.currentTask = null;
        sessionState.currentSession = null;
        sessionState.loadError = 'Network timeout';

        const { container } = render(
            <LanguageProvider>
                <AppRoot />
            </LanguageProvider>,
        );

        const main = await screen.findByRole('main');
        expect(main).toHaveAttribute('id', 'main-content');
        expect(container.querySelectorAll('main')).toHaveLength(1);
        expect(main.querySelector('section[aria-labelledby="chat-page-title"]')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Network timeout');
        expect(await runLandmarkAxe(container)).toEqual([]);
    });

    it('exposes top-level banner, navigation, main, and contentinfo landmarks on LandingPage', async () => {
        const { container } = render(
            <LanguageProvider>
                <LandingPage />
            </LanguageProvider>,
        );

        const root = container.firstElementChild as HTMLElement;
        expect(root.tagName).toBe('DIV');

        const skipLink = container.querySelector('a[href="#landing-content"]') as HTMLAnchorElement | null;
        const banner = screen.getByRole('banner');
        const navigation = screen.getByRole('navigation');
        const main = screen.getByRole('main');
        const contentinfo = screen.getByRole('contentinfo');

        expect(skipLink).toBeInTheDocument();
        expect(skipLink?.parentElement).toBe(root);
        expect(banner.parentElement).toBe(root);
        expect(main.parentElement).toBe(root);
        expect(contentinfo.parentElement).toBe(root);
        expect(banner.contains(navigation)).toBe(true);

        expect(main).toHaveAttribute('id', 'landing-content');
        expect(main).toHaveAttribute('tabindex', '-1');
        expect(container.querySelectorAll('#landing-content')).toHaveLength(1);
        expect(container.querySelectorAll('main')).toHaveLength(1);
        expect(main.contains(banner)).toBe(false);
        expect(main.contains(contentinfo)).toBe(false);

        skipLink!.focus();
        fireEvent.click(skipLink!);
        expect(main).toHaveFocus();

        expect(await runLandmarkAxe(container)).toEqual([]);
    });
});
