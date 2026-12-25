import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef, useState } from 'react';
import type { SessionSnapshotMessage } from '../../api/client';

const sessionState = vi.hoisted(() => ({
    currentTask: { id: 'task-1', name: '经营分析' } as { id: string; name: string } | null,
    currentSession: { id: 'session-1', taskId: 'task-1', name: '销售摘要' } as { id: string; taskId: string; name: string } | null,
    transcript: [] as SessionSnapshotMessage[],
}));

const runtimeMocks = vi.hoisted(() => ({
    answerClarificationViaRuntime: vi.fn(),
    getConfigViaRuntime: vi.fn(async () => ({
        api_key: 'sk-test',
        model: 'DeepSeek-V3',
        driver: 'postgres',
        database: 'demo',
    })),
    testDbViaRuntime: vi.fn(async () => ({ success: true, message: 'ok' })),
    testLlmViaRuntime: vi.fn(async () => ({ success: true, message: 'ok' })),
    createSampleDatabaseViaRuntime: vi.fn(async () => ({ success: true, message: 'ok' })),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
    getTranscriptViaRuntime: vi.fn(async () => sessionState.transcript),
    getSessionRunStateViaRuntime: vi.fn(async () => ({
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getSessionStateViaRuntime: vi.fn(async () => ({
        messages: sessionState.transcript,
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
}));

vi.mock('../../api/runtime-client', () => runtimeMocks);

vi.mock('../../api/chat-events', () => ({
    attachRunViaRuntime: vi.fn(),
    sendChatViaRuntime: vi.fn(),
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => {
        const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
        return {
            currentTask: sessionState.currentTask,
            currentSession: sessionState.currentSession,
            currentTranscript: sessionState.transcript,
            attachedFiles,
            setAttachedFiles,
            clearAttachedFiles: () => setAttachedFiles([]),
            setCurrentTranscript: vi.fn(),
            createSession: vi.fn(),
            createTask: vi.fn(),
            loadError: null,
            retryLoad: vi.fn(),
        };
    },
}));

import ChatArea from '../ChatArea';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';
import { formatModelLabel, ReadinessProvider } from '../../hooks/useReadiness';

describe('Segmented top bar and composer status footer', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionState.currentTask = { id: 'task-1', name: '经营分析' };
        sessionState.currentSession = { id: 'session-1', taskId: 'task-1', name: '销售摘要' };
        sessionState.transcript = [
            { id: 'u-1', role: 'user', content: '把三大行业的结果整理成一份报告' },
            { id: 'a-1', role: 'agent', messageId: 'm-1', content: '报告已经写好。' },
        ];
        runtimeMocks.getConfigViaRuntime.mockImplementation(async () => ({
            api_key: 'sk-test',
            model: 'DeepSeek-V3',
            driver: 'postgres',
            database: 'demo',
        }));
        runtimeMocks.testDbViaRuntime.mockImplementation(async () => ({ success: true, message: 'ok' }));
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('extracts active model label via formatModelLabel', () => {
        expect(formatModelLabel({ model: 'DeepSeek-V3' })).toBe('DeepSeek-V3');
        expect(formatModelLabel({ model: '  gpt-4o  ' })).toBe('gpt-4o');
        expect(formatModelLabel({ model: 'DeepSeek-V3', llm_enabled: false })).toBeUndefined();
        expect(formatModelLabel({ model: '   ' })).toBeUndefined();
        expect(formatModelLabel({})).toBeUndefined();
    });

    it('renders borderless active and empty headers matched to --frame-surface', () => {
        const { container, unmount } = render(
            <LanguageProvider>
                <PreviewProvider>
                    <ChatArea onToggleFilesDrawer={vi.fn()} />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const activeHeader = container.querySelector('header');
        expect(activeHeader).toBeInTheDocument();
        expect(activeHeader?.className).toContain('bg-[var(--frame-surface)]');
        expect(activeHeader?.className).not.toContain('border-b');
        unmount();

        sessionState.currentTask = null;
        sessionState.currentSession = null;
        const { container: emptyContainer } = render(
            <LanguageProvider>
                <PreviewProvider>
                    <ChatArea />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const emptyHeader = emptyContainer.querySelector('header');
        expect(emptyHeader).toBeInTheDocument();
        expect(emptyHeader?.className).toContain('bg-[var(--frame-surface)]');
        expect(emptyHeader?.className).not.toContain('border-b');
    });

    it('renders segmented Chat | Files switcher, toggles files drawer, restores focus via ref, and uses ghost Button for details', async () => {
        const filesRef = createRef<HTMLButtonElement>();
        const detailsRef = createRef<HTMLButtonElement>();
        const onToggleToolPanel = vi.fn();

        const Harness = () => {
            const [filesOpen, setFilesOpen] = useState(false);
            return (
                <LanguageProvider>
                    <PreviewProvider>
                        <ChatArea
                            isFilesDrawerOpen={filesOpen}
                            onToggleFilesDrawer={() => setFilesOpen((prev) => !prev)}
                            filesDrawerToggleRef={filesRef}
                            isToolPanelOpen={false}
                            onToggleToolPanel={onToggleToolPanel}
                            toolPanelToggleRef={detailsRef}
                            hasTools
                        />
                    </PreviewProvider>
                </LanguageProvider>
            );
        };

        render(<Harness />);

        const tablist = screen.getByRole('tablist', { name: '视图切换' });
        expect(tablist).toHaveAttribute('data-variant', 'segmented');

        const chatTab = screen.getByRole('tab', { name: '对话' });
        const filesTab = screen.getByRole('tab', { name: '文件' });
        expect(chatTab).toHaveAttribute('aria-selected', 'true');
        expect(filesTab).toHaveAttribute('aria-selected', 'false');
        expect(filesRef.current).toBe(filesTab);

        fireEvent.click(filesTab);
        await waitFor(() => {
            expect(filesTab).toHaveAttribute('aria-selected', 'true');
            expect(chatTab).toHaveAttribute('aria-selected', 'false');
        });

        fireEvent.click(chatTab);
        await waitFor(() => {
            expect(chatTab).toHaveAttribute('aria-selected', 'true');
            expect(filesTab).toHaveAttribute('aria-selected', 'false');
        });

        const detailsButton = screen.getByRole('button', { name: '打开详细信息' });
        expect(detailsButton).toHaveAttribute('data-slot', 'button');
        expect(detailsRef.current).toBe(detailsButton);
        fireEvent.click(detailsButton);
        expect(onToggleToolPanel).toHaveBeenCalledTimes(1);
    });

    it('keeps the top-bar details toggle enabled when allowEmptyInspector is true without tool calls', () => {
        const onToggleToolPanel = vi.fn();

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <ChatArea
                        isFilesDrawerOpen={false}
                        onToggleFilesDrawer={vi.fn()}
                        isToolPanelOpen={false}
                        onToggleToolPanel={onToggleToolPanel}
                        hasTools={false}
                        allowEmptyInspector
                    />
                </PreviewProvider>
            </LanguageProvider>,
        );

        const detailsButton = screen.getByRole('button', { name: '打开详细信息' });
        expect(detailsButton).not.toBeDisabled();
        fireEvent.click(detailsButton);
        expect(onToggleToolPanel).toHaveBeenCalledTimes(1);
    });

    it('renders composer status footer with active model, database, and session metadata and opens settings on click', async () => {
        const openSettings = vi.fn();

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <ReadinessProvider onOpenSettings={openSettings}>
                        <ChatArea onToggleFilesDrawer={vi.fn()} />
                    </ReadinessProvider>
                </PreviewProvider>
            </LanguageProvider>,
        );

        const modelButton = await screen.findByRole('button', { name: '当前模型：DeepSeek-V3，点击打开模型设置' });
        const dbButton = await screen.findByRole('button', { name: '当前数据源：demo，点击打开数据库设置' });
        expect(modelButton).toHaveTextContent('DeepSeek-V3');
        expect(dbButton).toHaveTextContent('demo');
        expect(screen.getByText('已完成 · 2 条消息')).toBeInTheDocument();

        // The standalone header database pill is removed; only one database trigger exists (in the composer footer).
        expect(screen.getAllByText('demo')).toHaveLength(1);

        fireEvent.click(modelButton);
        expect(openSettings).toHaveBeenCalledWith('model');

        fireEvent.click(dbButton);
        expect(openSettings).toHaveBeenCalledWith('database');
    });

    it('localizes the segmented top bar and composer status footer in English', async () => {
        localStorage.setItem('app_language', 'en');
        const openSettings = vi.fn();

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <ReadinessProvider onOpenSettings={openSettings}>
                        <ChatArea onToggleFilesDrawer={vi.fn()} />
                    </ReadinessProvider>
                </PreviewProvider>
            </LanguageProvider>,
        );

        expect(screen.getByRole('tablist', { name: 'Switch view' })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'false');

        expect(await screen.findByRole('button', { name: 'Active model: DeepSeek-V3. Open model settings' })).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Active data source: demo. Open database settings' })).toBeInTheDocument();
        expect(screen.getByText('Completed · 2 messages')).toBeInTheDocument();
    });

    it('applies conditional vertical separator rules on segmented TabsTrigger', () => {
        render(
            <Tabs defaultValue="first">
                <TabsList variant="segmented" aria-label="Segmented demo">
                    <TabsTrigger value="first">First</TabsTrigger>
                    <TabsTrigger value="second">Second</TabsTrigger>
                    <TabsTrigger value="third">Third</TabsTrigger>
                </TabsList>
            </Tabs>,
        );

        const list = screen.getByRole('tablist', { name: 'Segmented demo' });
        expect(list).toHaveAttribute('data-variant', 'segmented');

        const second = screen.getByRole('tab', { name: 'Second' });
        expect(second.className).toContain('group-data-[variant=segmented]/tabs-list:not-first:before:bg-border-strong');
        expect(second.className).toContain('group-data-[variant=segmented]/tabs-list:data-active:before:opacity-0');
        expect(second.className).toContain('group-data-[variant=segmented]/tabs-list:hover:before:opacity-0');
        expect(second.className).toContain('group-data-[variant=segmented]/tabs-list:[[data-slot=tabs-trigger][data-active]+&]:before:opacity-0');
        expect(second.className).toContain('group-data-[variant=segmented]/tabs-list:[[data-slot=tabs-trigger]:hover+&]:before:opacity-0');
    });
});
