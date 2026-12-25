import React, { Profiler, useCallback, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSnapshotMessage, SSEEvent } from '../../api/client';
import type { RuntimeChatHandle } from '../../api/chat-events';
import type { ToolData, ToolPanelFocusTarget } from '../ToolPanel';

const counters = vi.hoisted(() => ({
    markdownRenders: 0,
    widgetRenders: 0,
    agentTurnRenders: 0,
    sidebarRenders: 0,
    shellRenders: 0,
    renameSessionCalls: 0,
}));

const streamControl = vi.hoisted(() => ({
    onEvent: undefined as ((event: SSEEvent) => void) | undefined,
    onError: undefined as ((err: unknown) => void) | undefined,
    onFinish: undefined as (() => void) | undefined,
    transcript: [] as SessionSnapshotMessage[],
    sessionName: '新会话',
    taskName: '新任务',
}));

vi.mock('react-markdown', () => ({
    default: ({ children }: { children?: React.ReactNode }) => {
        counters.markdownRenders += 1;
        return <div data-testid="mock-markdown">{children}</div>;
    },
}));

vi.mock('../widgets/WidgetRenderer', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../widgets/WidgetRenderer')>();
    const Actual = mod.default as React.MemoExoticComponent<React.ComponentType<any>>;
    const Inner = Actual.type ?? Actual;
    const Tracked = React.memo(function TrackedWidgetRenderer(props: any) {
        counters.widgetRenders += 1;
        return <Inner {...props} />;
    });
    return { ...mod, default: Tracked };
});

vi.mock('../AgentTurn', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../AgentTurn')>();
    const Actual = mod.default as unknown as React.MemoExoticComponent<React.ComponentType<any>>;
    const Inner = Actual.type ?? Actual;
    const Tracked = React.memo(function TrackedAgentTurn(props: any) {
        counters.agentTurnRenders += 1;
        return <Inner {...props} />;
    });
    return { ...mod, default: Tracked };
});

vi.mock('../../api/chat-events', () => ({
    sendChatViaRuntime: vi.fn((
        _message: string,
        onEvent: (event: SSEEvent) => void,
        onError: (err: unknown) => void,
        onFinish: () => void,
    ): RuntimeChatHandle => {
        streamControl.onEvent = onEvent;
        streamControl.onError = onError;
        streamControl.onFinish = onFinish;
        return {
            detach: vi.fn(),
            cancel: vi.fn(async () => undefined),
            finished: Promise.resolve(),
            runId: () => 'run-1',
        };
    }),
    attachRunViaRuntime: vi.fn(),
}));

vi.mock('../../api/runtime-client', () => ({
    answerClarificationViaRuntime: vi.fn(),
    createSessionViaRuntime: vi.fn(),
    createTaskWithIdViaRuntime: vi.fn(),
    deleteSessionViaRuntime: vi.fn(),
    deleteTaskViaRuntime: vi.fn(),
    getConfigViaRuntime: vi.fn(async () => ({
        api_key: 'test-key',
        driver: 'sqlite',
        database: ':memory:',
    })),
    getRuntimeClient: vi.fn(() => ({ dispatch: vi.fn() })),
    getSessionStateViaRuntime: vi.fn(async () => ({
        messages: streamControl.transcript,
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getTranscriptViaRuntime: vi.fn(async () => streamControl.transcript),
    listKnowledgeViaRuntime: vi.fn(async () => []),
    listSessionsViaRuntime: vi.fn(async () => [{ id: 'session-1', taskId: 'task-1', name: streamControl.sessionName }]),
    listTasksViaRuntime: vi.fn(async () => [{ id: 'task-1', name: streamControl.taskName }]),
    prepareSessionViaRuntime: vi.fn(async () => undefined),
    readKnowledgeViaRuntime: vi.fn(async () => ({ content: '' })),
    renameSessionViaRuntime: vi.fn(async () => {
        counters.renameSessionCalls += 1;
    }),
    renameTaskViaRuntime: vi.fn(async () => undefined),
    saveKnowledgeViaRuntime: vi.fn(async () => undefined),
    steerAgentViaRuntime: vi.fn(async () => undefined),
    stopAgentViaRuntime: vi.fn(async () => undefined),
    subscribeRuntimeEvents: vi.fn(() => () => undefined),
    testDbViaRuntime: vi.fn(async () => ({ success: true })),
}));

vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => ({
        status: 'authenticated',
        user: { id: 'u1', username: 'tester', role: 'admin' },
        logout: vi.fn(),
    }),
}));

import ChatArea from '../ChatArea';
import AgentTurn, { type TurnAgentMessage } from '../AgentTurn';
import AgentMarkdown from '../AgentMarkdown';
import Sidebar from '../Sidebar';
import ToolPanel from '../ToolPanel';
import * as toolAudit from '../tool-audit';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider, usePreview, type PreviewMessage } from '../../context/PreviewContext';
import { ReadinessProvider } from '../../hooks/useReadiness';
import { SessionProvider } from '../../hooks/useSession';
import { CHAT_VIEW } from '../workspace-view';

function buildHistory(turnCount: number): SessionSnapshotMessage[] {
    const messages: SessionSnapshotMessage[] = [];
    for (let i = 1; i <= turnCount; i += 1) {
        messages.push({
            id: `u-${i}`,
            role: 'user',
            content: `Historical question ${i}`,
        });
        messages.push({
            id: `a-${i}-tools`,
            role: 'agent',
            messageId: `msg-${i}-tools`,
            content: '',
            reasoningContent: `Reasoning ${i}`,
            toolCallsById: {
                [`t-${i}-1`]: {
                    toolCallId: `t-${i}-1`,
                    name: 'search_knowledge',
                    arguments: { query: `metric_${i}` },
                    result: `Found doc ${i}`,
                    details: { query: `metric_${i}`, hits: 2 },
                    status: 'done',
                },
                [`t-${i}-2`]: {
                    toolCallId: `t-${i}-2`,
                    name: 'query_database',
                    arguments: { sql: `SELECT ${i} AS val` },
                    result: '1 rows',
                    details: {
                        preview: {
                            columns: ['val'],
                            rows: [[i]],
                            rowCount: 1,
                            truncated: false,
                        },
                    },
                    status: 'done',
                },
            },
            widgetsById: {},
            skillActivations: [],
            currentStage: 'executing_query',
            visitedStages: ['sent', 'understanding', 'executing_query'],
            terminalReason: null,
        });
        messages.push({
            id: `a-${i}-answer`,
            role: 'agent',
            messageId: `msg-${i}-answer`,
            content: `Historical **answer** ${i} with markdown details.`,
            reasoningContent: '',
            toolCallsById: {},
            widgetsById: {},
            skillActivations: [],
            currentStage: 'generating_answer',
            visitedStages: ['sent', 'understanding', 'executing_query', 'generating_answer'],
            terminalReason: 'completed',
        });
    }
    return messages;
}

const ShellHarness: React.FC = () => {
    counters.shellRenders += 1;
    const [tools, setTools] = useState<ToolData[]>([]);
    const [isToolPanelOpen, setIsToolPanelOpen] = useState(false);
    const [toolFocusTarget, setToolFocusTarget] = useState<ToolPanelFocusTarget | null>(null);
    const seqRef = React.useRef(0);

    const handleUpdateTools = useCallback((nextTools: ToolData[]) => {
        setTools((prev) => (prev.length === 0 && nextTools.length === 0 ? prev : nextTools));
    }, []);

    const openToolPanel = useCallback((target?: Omit<ToolPanelFocusTarget, 'seq'>) => {
        if (target) {
            seqRef.current += 1;
            setToolFocusTarget({ ...target, seq: seqRef.current });
        }
        setIsToolPanelOpen(true);
    }, []);

    const closeToolPanel = useCallback(() => {
        setIsToolPanelOpen(false);
        setToolFocusTarget(null);
    }, []);

    const toggleToolPanel = useCallback(() => {
        setIsToolPanelOpen((prev) => !prev);
    }, []);

    const noop = useCallback(() => undefined, []);

    return (
        <ReadinessProvider onOpenSettings={noop} modelMissingSignal={0}>
            <SessionProvider>
                <Profiler
                    id="Sidebar"
                    onRender={() => {
                        counters.sidebarRenders += 1;
                    }}
                >
                    <Sidebar activeView={CHAT_VIEW} onNavigate={noop} />
                </Profiler>
                <ChatArea
                    onUpdateTools={handleUpdateTools}
                    onOpenToolPanel={openToolPanel}
                    onToggleToolPanel={toggleToolPanel}
                    isToolPanelOpen={isToolPanelOpen}
                    hasTools={tools.length > 0}
                />
                {isToolPanelOpen && (
                    <ToolPanel tools={tools} focusTarget={toolFocusTarget} onClose={closeToolPanel} />
                )}
            </SessionProvider>
        </ReadinessProvider>
    );
};

let emitPreviewFromShell: ((message: PreviewMessage) => void) | null = null;

const PreviewEmitterBridge: React.FC<{ onReady: (emit: (message: PreviewMessage) => void) => void }> = ({ onReady }) => {
    const { emitPreviewMessage } = usePreview();
    useEffect(() => {
        onReady(emitPreviewMessage);
    }, [emitPreviewMessage, onReady]);
    return null;
};

function renderShell() {
    emitPreviewFromShell = null;
    return render(
        <LanguageProvider>
            <PreviewProvider>
                <PreviewEmitterBridge onReady={(emit) => { emitPreviewFromShell = emit; }} />
                <ShellHarness />
            </PreviewProvider>
        </LanguageProvider>,
    );
}

describe('ChatArea performance & render isolation', () => {
    beforeEach(() => {
        counters.markdownRenders = 0;
        counters.widgetRenders = 0;
        counters.agentTurnRenders = 0;
        counters.sidebarRenders = 0;
        counters.shellRenders = 0;
        counters.renameSessionCalls = 0;
        streamControl.onEvent = undefined;
        streamControl.onError = undefined;
        streamControl.onFinish = undefined;
        streamControl.transcript = [];
        streamControl.sessionName = 'Existing Session';
        streamControl.taskName = 'Existing Task';
        window.localStorage.clear();
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('wraps AgentTurn and AgentMarkdown in React.memo', () => {
        expect((AgentTurn as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
        expect((AgentMarkdown as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
    });

    it('typing 20 characters in ChatComposer with 20 historical turns triggers 0 AgentTurn and 0 AgentMarkdown renders', async () => {
        streamControl.transcript = buildHistory(20);
        renderShell();

        await waitFor(() => {
            expect(screen.getByText(/Historical \*\*answer\*\* 20/i)).toBeInTheDocument();
        });

        const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
        counters.agentTurnRenders = 0;
        counters.markdownRenders = 0;
        counters.shellRenders = 0;
        counters.sidebarRenders = 0;

        let text = '';
        for (let i = 0; i < 20; i += 1) {
            text += String.fromCharCode(97 + (i % 26));
            fireEvent.change(textarea, { target: { value: text } });
        }

        expect(textarea.value).toHaveLength(20);
        expect(counters.agentTurnRenders).toBe(0);
        expect(counters.markdownRenders).toBe(0);
        expect(counters.shellRenders).toBe(0);
        expect(counters.sidebarRenders).toBe(0);
    });

    it('20 streaming text_delta flushes with ToolPanel closed trigger 0 AppShell renders, 0 Sidebar renders, and <= 1 AgentTurn render per flush', async () => {
        streamControl.transcript = buildHistory(20);
        renderShell();

        await waitFor(() => {
            expect(screen.getByText(/Historical \*\*answer\*\* 20/i)).toBeInTheDocument();
            expect(screen.getByRole('textbox')).toBeEnabled();
        });

        vi.useFakeTimers();

        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: 'New streaming question' } });
        fireEvent.keyDown(textarea, { key: 'Enter' });

        expect(streamControl.onEvent).toBeDefined();
        act(() => {
            streamControl.onEvent?.({
                type: 'message_start',
                message_id: 'live-msg-21',
                session_id: 'session-1',
            });
        });

        counters.shellRenders = 0;
        counters.sidebarRenders = 0;
        counters.agentTurnRenders = 0;

        for (let i = 1; i <= 20; i += 1) {
            act(() => {
                vi.advanceTimersByTime(65);
                streamControl.onEvent?.({
                    type: 'text_delta',
                    message_id: 'live-msg-21',
                    content: ` chunk-${i}`,
                    session_id: 'session-1',
                });
            });
        }

        expect(counters.shellRenders).toBe(0);
        expect(counters.sidebarRenders).toBe(0);
        expect(counters.agentTurnRenders).toBeGreaterThan(0);
        expect(counters.agentTurnRenders).toBeLessThanOrEqual(20);
        expect(screen.getByText(/chunk-20/)).toBeInTheDocument();

        act(() => {
            streamControl.onEvent?.({
                type: 'done',
                reason: 'completed',
                session_id: 'session-1',
            });
            streamControl.onFinish?.();
        });
    });

    it('preserves auto-naming on first user message, enables details button on first tool call, and flushes all tools + focuses clicked tool on ToolPanel open', async () => {
        streamControl.transcript = [];
        streamControl.sessionName = '新会话';
        streamControl.taskName = '新任务';
        renderShell();

        await waitFor(() => {
            expect(screen.getByRole('textbox')).toBeEnabled();
        });

        const detailsButton = screen.getByRole('button', { name: /打开详细信息|Open details/i });
        expect(detailsButton).toBeDisabled();

        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: '统计各地区销售额' } });
        fireEvent.keyDown(textarea, { key: 'Enter' });

        // Automatic session naming happens immediately on user message send even while streaming.
        await waitFor(() => {
            expect(counters.renameSessionCalls).toBe(1);
        });

        act(() => {
            streamControl.onEvent?.({
                type: 'message_start',
                message_id: 'live-tools-msg',
                session_id: 'session-1',
            });
            streamControl.onEvent?.({
                type: 'tool_call',
                message_id: 'live-tools-msg',
                tool_call_id: 'tc-1',
                name: 'search_knowledge',
                arguments: { query: '销售额' },
                session_id: 'session-1',
            });
            streamControl.onEvent?.({
                type: 'tool_result',
                message_id: 'live-tools-msg',
                tool_call_id: 'tc-1',
                name: 'search_knowledge',
                content: 'ok',
                session_id: 'session-1',
            });
        });

        // Header details button enables as soon as the first tool arrives, even with ToolPanel closed.
        await waitFor(() => {
            expect(detailsButton).toBeEnabled();
        });

        counters.shellRenders = 0;

        // Second tool arrives while ToolPanel is closed: AppShell should not re-render.
        act(() => {
            streamControl.onEvent?.({
                type: 'tool_call',
                message_id: 'live-tools-msg',
                tool_call_id: 'tc-2',
                name: 'query_database',
                arguments: { sql: 'SELECT 42 AS total' },
                session_id: 'session-1',
            });
            streamControl.onEvent?.({
                type: 'tool_result',
                message_id: 'live-tools-msg',
                tool_call_id: 'tc-2',
                name: 'query_database',
                content: '1 rows',
                session_id: 'session-1',
            });
        });

        expect(counters.shellRenders).toBe(0);

        // Clicking tool #2 in AgentTurn opens ToolPanel, flushes all tools, and expands/focuses tc-2 immediately.
        const toolButton = screen.getByRole('button', { name: /执行数据查询/ });
        fireEvent.click(toolButton);

        await waitFor(() => {
            const focusedRow = document.getElementById('tool-thread-item-tc-2');
            expect(focusedRow).not.toBeNull();
            expect(focusedRow?.querySelector('button[aria-expanded="true"]')).not.toBeNull();
            expect(document.getElementById('tool-thread-item-tc-1')).not.toBeNull();
        });
    });

    it('collapsed ThreadItem rows in ToolPanel skip JSON.stringify and extractTabularDetails until expanded', () => {
        const tools: ToolData[] = Array.from({ length: 40 }, (_, i) => ({
            toolCallId: `tool-${i + 1}`,
            messageId: 'm-1',
            turnKey: 'turn-1',
            name: 'query_database',
            args: { sql: `SELECT ${i + 1}` },
            result: '1 rows',
            details: {
                preview: {
                    columns: ['n'],
                    rows: [[i + 1]],
                    rowCount: 1,
                    truncated: false,
                },
            },
            status: 'done',
        }));

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const tabularSpy = vi.spyOn(toolAudit, 'extractTabularDetails');

        const { rerender } = render(
            <LanguageProvider>
                <ToolPanel tools={tools} focusTarget={{ tab: 'trace', seq: 1 }} />
            </LanguageProvider>,
        );

        // Only 1 row (defaultOpenToolId = tool-40) is expanded; the 39 collapsed rows must not run extractTabularDetails.
        expect(tabularSpy).toHaveBeenCalledTimes(1);

        // Collapse the single open row so all 40 rows are collapsed.
        const openButton = document.querySelector('#tool-thread-item-tool-40 button[aria-expanded="true"]') as HTMLButtonElement;
        expect(openButton).not.toBeNull();
        fireEvent.click(openButton);

        stringifySpy.mockClear();
        tabularSpy.mockClear();

        // Re-render ToolPanel with all 40 rows collapsed.
        rerender(
            <LanguageProvider>
                <ToolPanel tools={[...tools]} focusTarget={{ tab: 'trace', seq: 1 }} />
            </LanguageProvider>,
        );

        expect(stringifySpy).not.toHaveBeenCalled();
        expect(tabularSpy).not.toHaveBeenCalled();

        // Expanding a collapsed row computes and displays its details.
        const firstRowButton = document.querySelector('#tool-thread-item-tool-1 button[aria-expanded="false"]') as HTMLButtonElement;
        fireEvent.click(firstRowButton);

        expect(tabularSpy).toHaveBeenCalledTimes(1);
        expect(document.getElementById('tool-thread-content-tool-1')).not.toBeNull();
    });

    it('ticking the 1-second elapsed timer on a running AgentTurn does not re-render AgentMarkdown or WidgetRenderer', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

        const agents: TurnAgentMessage[] = [
            {
                role: 'agent',
                id: 'a-live',
                messageId: 'a-live',
                content: 'Streaming answer text',
                transientContent: '',
                reasoningContent: 'Thinking step',
                toolCallsById: {},
                widgetsById: {
                    w1: {
                        widget_id: 'w1',
                        kind: 'kpi',
                        title: 'Total Sales',
                        value: 1234,
                        status: 'ready',
                    },
                },
                skillActivations: [],
                terminalReason: null,
            },
        ];

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <AgentTurn
                        agents={agents}
                        running={true}
                        startedAt={Date.now()}
                        currentSessionId="s1"
                        toolLabel={(tool) => tool.name}
                        skillLabel={(skill) => skill.name}
                    />
                </PreviewProvider>
            </LanguageProvider>,
        );

        expect(screen.getByText(/0 秒/)).toBeInTheDocument();

        counters.markdownRenders = 0;
        counters.widgetRenders = 0;

        act(() => {
            vi.advanceTimersByTime(5000);
        });

        expect(screen.getByText(/5 秒/)).toBeInTheDocument();
        expect(counters.markdownRenders).toBe(0);
        expect(counters.widgetRenders).toBe(0);
    });

    it('supports PreviewContext drill_down draft injection and auto-send via composer handle', async () => {
        streamControl.transcript = [];
        renderShell();

        await waitFor(() => {
            expect(screen.getByRole('textbox')).toBeInTheDocument();
        });

        vi.useFakeTimers();
        act(() => {
            emitPreviewFromShell?.({
                type: 'drill_down',
                dimension: '地区',
                value: '华东',
                chartTitle: '销售趋势',
            });
        });

        const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(textarea.value).toContain('销售趋势');
        expect(textarea.value).toContain('华东');

        act(() => {
            vi.advanceTimersByTime(120);
        });

        expect(streamControl.onEvent).toBeDefined();
        expect(textarea.value).toBe('');
    });
});
