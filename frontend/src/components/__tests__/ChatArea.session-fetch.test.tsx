import { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionContextType } from '../../hooks/useSession';

const harness = vi.hoisted(() => ({
    dispatched: [] as Array<{ type: string; sessionId?: string }>,
    activeRunBySession: {} as Record<string, { runId: string; startedAt: number } | null>,
    eventSequenceBySession: {} as Record<string, number>,
    attached: [] as Array<{ runId: string; cursor: { sequence: number; instance?: string }; sessionId?: string }>,
}));

vi.mock('@data-agent/transport', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@data-agent/transport')>();
    return {
        ...actual,
        createHttpTransport: () => ({
            dispatch: vi.fn(async (env: { command: { type: string; sessionId?: string } }) => {
                const command = env.command;
                harness.dispatched.push({ type: command.type, ...(command.sessionId ? { sessionId: command.sessionId } : {}) });
                if (command.type === 'task.list') {
                    return { protocolVersion: 1, requestId: 'r', response: { type: 'list.result', entity: 'task', items: [{ id: 'task-1', name: 'Sales', createdAt: 1, updatedAt: 1 }] } };
                }
                if (command.type === 'session.list') {
                    return {
                        protocolVersion: 1,
                        requestId: 'r',
                        response: {
                            type: 'list.result',
                            entity: 'session',
                            items: [
                                { id: 'session-1', taskId: 'task-1', name: 'Session 1', createdAt: 1, updatedAt: 1 },
                                { id: 'session-2', taskId: 'task-1', name: 'Session 2', createdAt: 2, updatedAt: 2 },
                            ],
                        },
                    };
                }
                if (command.type === 'session.prepare') {
                    return { protocolVersion: 1, requestId: 'r', response: { type: 'runtime.probe.result', service: 'data-agent-runtime', runtimeVersion: '0.1.0' } };
                }
                if (command.type === 'session.transcript') {
                    const sessionId = command.sessionId ?? '';
                    return {
                        protocolVersion: 1,
                        requestId: 'r',
                        response: {
                            type: 'session.transcript.result',
                            messages: [{ id: `u-${sessionId}`, role: 'user', content: `Prompt for ${sessionId}`, timestamp: 1 }],
                            inProgressRun: harness.activeRunBySession[sessionId] ?? null,
                            pendingClarification: null,
                            eventSequence: harness.eventSequenceBySession[sessionId] ?? 5,
                            eventInstance: 'inst-bench',
                        },
                    };
                }
                if (command.type === 'session.state') {
                    const sessionId = command.sessionId ?? '';
                    return {
                        protocolVersion: 1,
                        requestId: 'r',
                        response: {
                            type: 'session.state.result',
                            inProgressRun: harness.activeRunBySession[sessionId] ?? null,
                            pendingClarification: null,
                            eventSequence: harness.eventSequenceBySession[sessionId] ?? 5,
                            eventInstance: 'inst-bench',
                        },
                    };
                }
                if (command.type === 'config.get') {
                    return { protocolVersion: 1, requestId: 'r', response: { type: 'config.get.result', config: {} } };
                }
                return { protocolVersion: 1, requestId: 'r', response: { type: 'runtime.probe.result', service: 'data-agent-runtime', runtimeVersion: '0.1.0' } };
            }),
        }),
    };
});

vi.mock('../../api/runtime-client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api/runtime-client')>();
    return {
        ...actual,
        subscribeRuntimeEvents: vi.fn(() => () => undefined),
    };
});

vi.mock('../../api/chat-events', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api/chat-events')>();
    return {
        ...actual,
        attachRunViaRuntime: vi.fn((runId: string, cursor: { sequence: number; instance?: string }, _onEvent, _onError, _onFinish, sessionId?: string) => {
            harness.attached.push({ runId, cursor, sessionId });
            return {
                cancel: vi.fn(),
                detach: vi.fn(),
                runId: () => runId,
                finished: new Promise<void>(() => undefined),
            };
        }),
    };
});

import ChatArea from '../ChatArea';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';
import { SessionProvider, useSession } from '../../hooks/useSession';

let latestSessionApi: SessionContextType | null = null;
function SessionBridge() {
    const api = useSession();
    useEffect(() => {
        latestSessionApi = api;
    }, [api]);
    return null;
}

describe('SessionProvider + ChatArea fetch deduplication', () => {
    beforeEach(() => {
        window.localStorage.clear();
        harness.dispatched = [];
        harness.activeRunBySession = {};
        harness.eventSequenceBySession = {};
        harness.attached = [];
        latestSessionApi = null;
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('dispatches session.transcript once on initial load and uncached switch, and uses session.state on cached switches', async () => {
        render(
            <LanguageProvider>
                <PreviewProvider>
                    <SessionProvider>
                        <SessionBridge />
                        <ChatArea />
                    </SessionProvider>
                </PreviewProvider>
            </LanguageProvider>,
        );

        // 1. Initial load: exactly 1 session.transcript for session-1, 0 session.state.
        await waitFor(() => expect(latestSessionApi?.currentSession?.id).toBe('session-1'));
        await act(async () => { await Promise.resolve(); });
        expect(harness.dispatched.filter((c) => c.type === 'session.transcript')).toEqual([
            { type: 'session.transcript', sessionId: 'session-1' },
        ]);
        expect(harness.dispatched.filter((c) => c.type === 'session.state')).toEqual([]);

        // 2. Uncached switch to session-2: exactly 1 session.transcript for session-2, 0 session.state.
        harness.dispatched = [];
        act(() => latestSessionApi?.switchSession('session-2'));
        await waitFor(() => expect(latestSessionApi?.currentSession?.id).toBe('session-2'));
        await act(async () => { await Promise.resolve(); });
        expect(harness.dispatched.filter((c) => c.type === 'session.transcript')).toEqual([
            { type: 'session.transcript', sessionId: 'session-2' },
        ]);
        expect(harness.dispatched.filter((c) => c.type === 'session.state')).toEqual([]);

        // 3. Cached idle switch back to session-1: 1 session.state, 0 session.transcript.
        harness.dispatched = [];
        act(() => latestSessionApi?.switchSession('session-1'));
        await waitFor(() => expect(latestSessionApi?.currentSession?.id).toBe('session-1'));
        await waitFor(() => expect(harness.dispatched.filter((c) => c.type === 'session.state')).toHaveLength(1));
        expect(harness.dispatched.filter((c) => c.type === 'session.state')).toEqual([
            { type: 'session.state', sessionId: 'session-1' },
        ]);
        expect(harness.dispatched.filter((c) => c.type === 'session.transcript')).toEqual([]);

        // 4. Cached active switch to session-2: 1 session.state detects inProgressRun, then 1 session.transcript attaches stream.
        harness.dispatched = [];
        harness.activeRunBySession['session-2'] = { runId: 'run-active', startedAt: 42 };
        harness.eventSequenceBySession['session-2'] = 77;
        act(() => latestSessionApi?.switchSession('session-2'));
        await waitFor(() => expect(latestSessionApi?.currentSession?.id).toBe('session-2'));
        await waitFor(() => expect(harness.dispatched.filter((c) => c.type === 'session.state')).toEqual([
            { type: 'session.state', sessionId: 'session-2' },
        ]));
        await waitFor(() => expect(harness.dispatched.filter((c) => c.type === 'session.transcript')).toEqual([
            { type: 'session.transcript', sessionId: 'session-2' },
        ]));
        await waitFor(() => expect(harness.attached).toEqual([
            { runId: 'run-active', cursor: { sequence: 77, instance: 'inst-bench' }, sessionId: 'session-2' },
        ]));
    });
});
