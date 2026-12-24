import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

type Listener = (raw: unknown) => void;
const runtime = vi.hoisted(() => ({
    listener: undefined as Listener | undefined,
    options: undefined as { afterSequence?: number; onConnected?: () => void; onConnectionChange?: (state: string) => void } | undefined,
    state: undefined as unknown,
    initialSessionState: null as { sessionId: string; state: unknown } | null,
    currentTranscript: [{ id: 'u1', role: 'user', content: '三行业指标' }] as Array<Record<string, unknown>>,
    runStateReads: 0,
    fullStateReads: 0,
    subscribeCalls: 0,
    transcriptReloads: 0,
    sequence: 100,
}));

vi.mock('../../api/runtime-client', () => ({
    answerClarificationViaRuntime: vi.fn(),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
    getRuntimeClient: vi.fn(() => ({ dispatch: vi.fn() })),
    getSessionRunStateViaRuntime: vi.fn(async () => {
        runtime.runStateReads += 1;
        const s = runtime.state as { inProgressRun?: unknown; pendingClarification?: unknown; eventSequence?: number; eventInstance?: string } | undefined;
        return {
            inProgressRun: s?.inProgressRun ?? null,
            pendingClarification: s?.pendingClarification ?? null,
            eventSequence: s?.eventSequence ?? 0,
            ...(s?.eventInstance ? { eventInstance: s.eventInstance } : {}),
        };
    }),
    getSessionStateViaRuntime: vi.fn(async () => {
        runtime.fullStateReads += 1;
        return runtime.state;
    }),
    getTranscriptViaRuntime: vi.fn(async () => {
        runtime.transcriptReloads += 1;
        return [
            { id: 'u1', role: 'user', content: '三行业指标' },
            { id: 'a1', role: 'agent', content: '完整的最终回答', messageId: 'a1', toolCallsById: {}, widgetsById: {}, skillActivations: [], currentStage: 'generating_answer', visitedStages: ['sent'], terminalReason: 'completed' },
        ];
    }),
    subscribeRuntimeEvents: vi.fn((listener: Listener, _sessionId?: string, options?: { afterSequence?: number; onConnected?: () => void }) => {
        runtime.subscribeCalls += 1;
        runtime.listener = listener;
        runtime.options = options;
        options?.onConnected?.();
        return () => { runtime.listener = undefined; };
    }),
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => ({
        currentTask: { id: 'task-1', name: 'Task' },
        currentSession: { id: 'session-1', taskId: 'task-1', name: 'Session' },
        currentTranscript: runtime.currentTranscript,
        initialSessionState: runtime.initialSessionState,
        attachedFiles: [],
        setAttachedFiles: vi.fn(),
        setCurrentTranscript: vi.fn(),
        clearAttachedFiles: vi.fn(),
        createSession: vi.fn(),
    }),
}));

import ChatArea from '../ChatArea';
import { answerClarificationViaRuntime } from '../../api/runtime-client';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';

const renderChat = () => render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

function emit(event: unknown) {
    act(() => {
        runtime.listener?.({ protocolVersion: 1, sequence: ++runtime.sequence, requestId: 'r', sessionId: 'session-1', runId: 'run-1', timestamp: 1, event });
    });
}

describe('ChatArea restoring a session', () => {
    beforeEach(() => {
        runtime.listener = undefined;
        runtime.options = undefined;
        runtime.initialSessionState = null;
        runtime.currentTranscript = [{ id: 'u1', role: 'user', content: '三行业指标' }];
        runtime.runStateReads = 0;
        runtime.fullStateReads = 0;
        runtime.subscribeCalls = 0;
        runtime.transcriptReloads = 0;
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });
    afterEach(() => { vi.clearAllTimers(); });

    it('keeps following a run that is still going and reloads the transcript when it ends', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        expect(runtime.options?.afterSequence).toBe(41);
        emit({ type: 'agent.message_started', messageId: 'm-live' });
        emit({ type: 'agent.text_delta', delta: '实时的尾部内容' });
        await waitFor(() => expect(screen.getByText(/实时的尾部内容/)).toBeTruthy());
        emit({ type: 'agent.completed' });
        await waitFor(() => expect(runtime.transcriptReloads).toBe(1));
        await waitFor(() => expect(screen.getByText(/完整的最终回答/)).toBeTruthy());
    });

    it('ends a followed run as interrupted when a resync finds it gone, e.g. after a server restart', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        emit({ type: 'agent.message_started', messageId: 'm-live' });
        emit({ type: 'agent.text_delta', delta: '先确认两个口径：' });
        await waitFor(() => expect(screen.getByText(/先确认两个口径/)).toBeTruthy());

        // The restarted server has no run in progress, and no completion event will come.
        runtime.state = { messages: [{ id: 'u1', role: 'user', content: '三行业指标' }], inProgressRun: null, pendingClarification: null, eventSequence: 0 };
        await act(async () => { (runtime.options as { onResync?: (reason: string) => void } | undefined)?.onResync?.('restarted'); });
        await waitFor(() => expect(screen.getAllByText(/服务中断，本轮没有完成/).length).toBeGreaterThan(0));
        // The conversation is what the server kept; the stream is let go.
        expect(screen.queryByText(/先确认两个口径/)).toBeNull();
        expect(runtime.listener).toBeUndefined();
    });

    it('closes a followed run normally when evicted events hid its completion', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }, { id: 'a1', role: 'agent', content: '已完成的回答', messageId: 'a1', toolCallsById: {}, widgetsById: {}, skillActivations: [], currentStage: 'generating_answer', visitedStages: ['sent'], terminalReason: 'completed' }],
            inProgressRun: null,
            pendingClarification: null,
            eventSequence: 400,
        };
        await act(async () => { (runtime.options as { onResync?: (reason: string) => void } | undefined)?.onResync?.('evicted'); });
        await waitFor(() => expect(screen.getByText(/已完成的回答/)).toBeTruthy());
        expect(screen.queryByText(/服务中断，本轮没有完成/)).toBeNull();
        expect(runtime.listener).toBeUndefined();
    });

    it('ends a followed run, saying why, when the server refuses its event stream', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        await act(async () => { runtime.options?.onConnectionChange?.('rejected'); });
        await waitFor(() => expect(screen.getAllByText(/服务拒绝了本会话的事件订阅/).length).toBeGreaterThan(0));
        expect(runtime.listener).toBeUndefined();
    });

    it('ends a followed run as interrupted when the session now runs a different one', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        runtime.state = { messages: [{ id: 'u1', role: 'user', content: '三行业指标' }], inProgressRun: { runId: 'run-2', startedAt: 2 }, pendingClarification: null, eventSequence: 0 };
        await act(async () => { (runtime.options as { onResync?: (reason: string) => void } | undefined)?.onResync?.('restarted'); });
        await waitFor(() => expect(screen.getAllByText(/服务中断，本轮没有完成/).length).toBeGreaterThan(0));
        expect(runtime.listener).toBeUndefined();
    });

    it('keeps following a run that a resync finds still in progress', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 41,
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }, { id: 'a0', role: 'agent', content: '重载后的进度', messageId: 'a0', toolCallsById: {}, widgetsById: {}, skillActivations: [], currentStage: 'generating_answer', visitedStages: ['sent'], terminalReason: null }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: null,
            eventSequence: 60,
        };
        await act(async () => { (runtime.options as { onResync?: (reason: string) => void } | undefined)?.onResync?.('evicted'); });
        await waitFor(() => expect(screen.getByText(/重载后的进度/)).toBeTruthy());
        expect(runtime.listener).toBeDefined();
        expect(screen.queryByText(/服务中断，本轮没有完成/)).toBeNull();
    });

    it('shows the clarification the run is waiting on', async () => {
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: { clarificationId: 'c-1', question: '按哪个口径统计？', options: ['累计', '当月'] },
            eventSequence: 7,
        };
        renderChat();
        await waitFor(() => expect(screen.getByText('按哪个口径统计？')).toBeTruthy());
    });

    it('does not subscribe for a session whose run already ended', async () => {
        runtime.state = { messages: [], inProgressRun: null, pendingClarification: null, eventSequence: 3 };
        renderChat();
        await waitFor(() => expect(screen.getByText('三行业指标')).toBeTruthy());
        await act(async () => { await Promise.resolve(); });
        expect(runtime.subscribeCalls).toBe(0);
        // Cached idle switch calls lightweight session.state once and never fetches full session.transcript.
        expect(runtime.runStateReads).toBe(1);
        expect(runtime.fullStateReads).toBe(0);
    });

    it('consumes initialSessionState directly without redundant session.state or session.transcript calls', async () => {
        runtime.initialSessionState = {
            sessionId: 'session-1',
            state: {
                messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
                inProgressRun: { runId: 'run-initial', startedAt: 10 },
                pendingClarification: { clarificationId: 'c-init', question: '确认口径？', options: ['含税', '不含税'] },
                eventSequence: 55,
                eventInstance: 'inst-initial',
            },
        };
        renderChat();
        await waitFor(() => expect(runtime.listener).toBeDefined());
        expect(runtime.options?.afterSequence).toBe(55);
        expect(screen.getByText('确认口径？')).toBeTruthy();
        expect(runtime.runStateReads).toBe(0);
        expect(runtime.fullStateReads).toBe(0);
    });
});

describe('ChatArea clarification', () => {
    beforeEach(() => {
        runtime.listener = undefined;
        runtime.initialSessionState = null;
        runtime.runStateReads = 0;
        runtime.fullStateReads = 0;
        runtime.state = {
            messages: [{ id: 'u1', role: 'user', content: '三行业指标' }],
            inProgressRun: { runId: 'run-1', startedAt: 1 },
            pendingClarification: { clarificationId: 'c-1', question: '按哪个口径统计？', options: ['累计', '当月'] },
            eventSequence: 7,
        };
        vi.mocked(answerClarificationViaRuntime).mockReset().mockResolvedValue(undefined);
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('prefers a selected option over bottom input, and falls back to bottom input when unselected', async () => {
        renderChat();
        const input = await screen.findByRole('textbox', { name: '输入你的回答...' });
        fireEvent.change(input, { target: { value: '自定义口径说明' } });

        const option = await screen.findByRole('button', { name: '累计' });
        fireEvent.click(option);
        expect(answerClarificationViaRuntime).not.toHaveBeenCalled();
        expect(option).toHaveAttribute('aria-pressed', 'true');
        expect((input as HTMLTextAreaElement).value).toBe('自定义口径说明');

        // Option takes precedence over bottom input while selected.
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
        await waitFor(() => expect(answerClarificationViaRuntime).toHaveBeenCalledWith('c-1', '累计', 'session-1'));
    });

    it('uses the bottom input once an option is unselected, and locks the main composer while waiting', async () => {
        renderChat();
        const mainInput = await screen.findByPlaceholderText('请先在上方澄清卡片中选择或输入回答...');
        expect(mainInput).toBeDisabled();

        const option = await screen.findByRole('button', { name: '累计' });
        fireEvent.click(option);
        expect(option).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(option);
        expect(option).toHaveAttribute('aria-pressed', 'false');

        const input = screen.getByRole('textbox', { name: '输入你的回答...' });
        fireEvent.change(input, { target: { value: '累计，含退款' } });
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
        await waitFor(() => expect(answerClarificationViaRuntime).toHaveBeenCalledWith('c-1', '累计，含退款', 'session-1'));
    });

    it('supports roving tabIndex, vertical arrow-key navigation, and click-to-deselect on clarification options', async () => {
        renderChat();
        const group = await screen.findByRole('group', { name: '候选回答' });
        expect(group).toHaveAttribute('data-orientation', 'vertical');

        const firstOption = screen.getByRole('button', { name: '累计' });
        const secondOption = screen.getByRole('button', { name: '当月' });

        expect(firstOption).toHaveAttribute('aria-pressed', 'false');
        expect(secondOption).toHaveAttribute('aria-pressed', 'false');
        expect(firstOption).toHaveAttribute('tabindex', '0');
        expect(secondOption).toHaveAttribute('tabindex', '-1');

        firstOption.focus();
        fireEvent.keyDown(firstOption, { key: 'ArrowDown' });
        await waitFor(() => expect(secondOption).toHaveFocus());
        expect(secondOption).toHaveAttribute('tabindex', '0');
        expect(firstOption).toHaveAttribute('tabindex', '-1');

        fireEvent.keyDown(secondOption, { key: 'ArrowUp' });
        await waitFor(() => expect(firstOption).toHaveFocus());
        expect(firstOption).toHaveAttribute('tabindex', '0');
        expect(secondOption).toHaveAttribute('tabindex', '-1');

        fireEvent.click(firstOption);
        expect(firstOption).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(firstOption);
        expect(firstOption).toHaveAttribute('aria-pressed', 'false');
    });

    it('sends the answer without adding it to the conversation', async () => {
        renderChat();
        fireEvent.click(await screen.findByRole('button', { name: '当月' }));
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
        await waitFor(() => expect(answerClarificationViaRuntime).toHaveBeenCalledWith('c-1', '当月', 'session-1'));
        expect(document.querySelectorAll('[data-message-role="user"]')).toHaveLength(1);
    });

    it('closes the card once the answer is sent, while the run goes on', async () => {
        renderChat();
        fireEvent.click(await screen.findByRole('button', { name: '累计' }));
        fireEvent.click(screen.getByRole('button', { name: '提交' }));
        await waitFor(() => expect(screen.queryByText('按哪个口径统计？')).toBeNull());
        emit({ type: 'agent.message_started', messageId: 'm-after' });
        emit({ type: 'agent.text_delta', delta: '按累计口径继续' });
        await waitFor(() => expect(screen.getByText(/按累计口径继续/)).toBeTruthy());
        expect(screen.queryByText('按哪个口径统计？')).toBeNull();
    });

    it('closes the card when the runtime settles the clarification', async () => {
        renderChat();
        await screen.findByText('按哪个口径统计？');
        await waitFor(() => expect(runtime.listener).toBeDefined());
        emit({ type: 'clarification.settled', clarificationId: 'c-1', outcome: 'expired' });
        await waitFor(() => expect(screen.queryByText('按哪个口径统计？')).toBeNull());
    });

    it('does not send while an IME is composing, and sends on a plain Enter', async () => {
        renderChat();
        const input = await screen.findByRole('textbox', { name: '输入你的回答...' });
        fireEvent.change(input, { target: { value: '当月' } });
        fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
        expect(answerClarificationViaRuntime).not.toHaveBeenCalled();
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(answerClarificationViaRuntime).toHaveBeenCalledWith('c-1', '当月', 'session-1'));
    });

    it('announces incoming clarification via polite role=status and keeps interactive controls outside alert/assertive regions', async () => {
        renderChat();
        const optionGroup = await screen.findByRole('group', { name: '候选回答' });
        const input = screen.getByRole('textbox', { name: '输入你的回答...' });
        const submit = screen.getByRole('button', { name: '提交' });

        for (const control of [optionGroup, input, submit]) {
            expect(control.closest('[role="alert"]')).toBeNull();
            expect(control.closest('[aria-live="assertive"]')).toBeNull();
        }

        const statuses = screen.getAllByRole('status');
        expect(statuses.some((node) => node.textContent?.includes('需要你的澄清') && node.textContent?.includes('按哪个口径统计？'))).toBe(true);
    });

    it('renders user bubble HH:mm timestamp when valid and renders clarification card without a 32px avatar gutter', async () => {
        const userTimestamp = new Date(2026, 3, 15, 19, 59, 0).getTime();
        runtime.currentTranscript = [
            { id: 'u1', role: 'user', content: '把三大行业的结果整理成一份报告', timestamp: userTimestamp },
        ];
        runtime.state = {
            messages: runtime.currentTranscript,
            inProgressRun: null,
            pendingClarification: {
                clarificationId: 'c-1',
                question: '按哪个口径统计？',
                options: ['累计', '当月'],
                createdAt: userTimestamp + 1000,
            },
            eventSequence: 41,
        };
        const { container } = renderChat();

        const userRow = await waitFor(() => {
            const row = container.querySelector('[data-message-role="user"]');
            expect(row?.textContent).toContain('把三大行业的结果整理成一份报告');
            return row as HTMLElement;
        });
        const timeEl = userRow.querySelector('time');
        expect(timeEl).not.toBeNull();
        expect(timeEl).toHaveTextContent('19:59');

        const clarificationTitle = await screen.findByText('按哪个口径统计？');
        const clarificationRow = clarificationTitle.closest('.w-full');
        expect(clarificationRow).not.toBeNull();
        expect(clarificationRow?.children).toHaveLength(1);
    });
});
