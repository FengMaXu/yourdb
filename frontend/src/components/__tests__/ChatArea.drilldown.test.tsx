import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const runtimeMocks = vi.hoisted(() => ({
    sendChatViaRuntime: vi.fn(),
    steerAgentViaRuntime: vi.fn(),
}));

vi.mock('../../api/chat-events', () => ({
    attachRunViaRuntime: vi.fn(() => ({ runId: () => undefined, detach: vi.fn() })),
    sendChatViaRuntime: (
        content: string,
        _onEvent: unknown,
        _onError: unknown,
        onFinish: () => void,
        sessionId: string,
        _stream: unknown,
        attachments: string[],
    ) => {
        runtimeMocks.sendChatViaRuntime(content, sessionId, attachments);
        queueMicrotask(() => onFinish());
        return { runId: () => 'run-drill', detach: vi.fn() };
    },
}));

vi.mock('../../api/runtime-client', () => ({
    answerClarificationViaRuntime: vi.fn(),
    steerAgentViaRuntime: runtimeMocks.steerAgentViaRuntime,
    stopAgentViaRuntime: vi.fn(),
    getRuntimeClient: vi.fn(() => ({ dispatch: vi.fn() })),
    getSessionRunStateViaRuntime: vi.fn(async () => ({
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getSessionStateViaRuntime: vi.fn(async () => ({
        messages: [{ id: 'u1', role: 'user', content: 'Revenue overview' }],
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getTranscriptViaRuntime: vi.fn(async () => []),
    subscribeRuntimeEvents: vi.fn(() => () => undefined),
}));

const sessionControl = vi.hoisted(() => ({
    sessionId: 'session-1',
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => ({
        currentTask: { id: 'task-1', name: 'Task' },
        currentSession: { id: sessionControl.sessionId, taskId: 'task-1', name: 'Session' },
        currentTranscript: [{ id: 'u1', role: 'user', content: 'Revenue overview' }],
        attachedFiles: [],
        setAttachedFiles: vi.fn(),
        setCurrentTranscript: vi.fn(),
        clearAttachedFiles: vi.fn(),
        createSession: vi.fn(),
    }),
}));

import { useEffect, useState } from 'react';
import ChatArea from '../ChatArea';
import { LanguageProvider, useLanguage } from '../../context/LanguageContext';
import { PreviewProvider, usePreview, type PreviewMessage } from '../../context/PreviewContext';

const LanguageSwitcher = () => {
    const { setLanguage } = useLanguage();
    return (
        <div>
            <button type="button" onClick={() => setLanguage('en')}>switch-en</button>
            <button type="button" onClick={() => setLanguage('zh')}>switch-zh</button>
        </div>
    );
};

let emitFromPreview: ((message: PreviewMessage) => void) | null = null;

const PreviewBridge = ({ onReady }: { onReady: (emit: (message: PreviewMessage) => void) => void }) => {
    const { emitPreviewMessage } = usePreview();
    useEffect(() => {
        onReady(emitPreviewMessage);
    }, [emitPreviewMessage, onReady]);
    return null;
};

const Harness = () => {
    const [, setTick] = useState(0);
    return (
        <LanguageProvider>
            <PreviewProvider>
                <PreviewBridge onReady={(emit) => { emitFromPreview = emit; }} />
                <LanguageSwitcher />
                <button
                    type="button"
                    onClick={() => {
                        sessionControl.sessionId = 'session-2';
                        setTick((n) => n + 1);
                    }}
                >
                    switch-session-2
                </button>
                <ChatArea />
            </PreviewProvider>
        </LanguageProvider>
    );
};

const renderChatWithLanguageSwitcher = () => render(<Harness />);

describe('ChatArea PreviewContext drill-down and navigate-back handling', () => {
    beforeEach(() => {
        sessionControl.sessionId = 'session-1';
        emitFromPreview = null;
        localStorage.setItem('yourdb_lang', 'zh');
        runtimeMocks.sendChatViaRuntime.mockClear();
        runtimeMocks.steerAgentViaRuntime.mockClear();
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(() => {
        localStorage.removeItem('yourdb_lang');
    });

    it('ignores raw cross-origin window MessageEvent for drill_down and navigate_back', async () => {
        renderChatWithLanguageSwitcher();

        act(() => {
            window.dispatchEvent(new MessageEvent('message', {
                origin: 'http://evil.example',
                data: {
                    type: 'drill_down',
                    chartTitle: 'AUDIT_POSTMESSAGE_MARKER',
                    value: 'MARKER_VALUE',
                    dimension: 'MARKER_DIM',
                },
            }));
            window.dispatchEvent(new MessageEvent('message', {
                origin: 'http://evil.example',
                data: {
                    type: 'navigate_back',
                    targetLevel: 'AUDIT_BACK_MARKER',
                },
            }));
        });

        await new Promise((resolve) => setTimeout(resolve, 150));

        expect(runtimeMocks.sendChatViaRuntime).not.toHaveBeenCalled();
        const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(textarea.value).toBe('');
    });

    it('rejects malformed, empty, non-string, and oversized preview payloads', async () => {
        renderChatWithLanguageSwitcher();

        act(() => {
            emitFromPreview?.({ type: 'drill_down', chartTitle: '', value: 'Q1', dimension: 'Region' });
            emitFromPreview?.({ type: 'drill_down', chartTitle: '   ', value: 'Q1', dimension: 'Region' });
            emitFromPreview?.({ type: 'drill_down', chartTitle: 123 as unknown as string, value: 'Q1', dimension: 'Region' });
            emitFromPreview?.({ type: 'drill_down', chartTitle: 'A'.repeat(501), value: 'Q1', dimension: 'Region' });
            emitFromPreview?.({ type: 'navigate_back', targetLevel: '   ' });
            emitFromPreview?.({ type: 'navigate_back', targetLevel: 'B'.repeat(501) });
            emitFromPreview?.({ type: 'navigate_back', targetLevel: null as unknown as string });
        });

        await new Promise((resolve) => setTimeout(resolve, 150));

        expect(runtimeMocks.sendChatViaRuntime).not.toHaveBeenCalled();
    });

    it('dispatches PreviewContext drill_down against the latest active session after switching sessions', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-session-2' }));

        act(() => {
            emitFromPreview?.({
                type: 'drill_down',
                chartTitle: 'Sales',
                value: 'East',
                dimension: 'Region',
            });
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        const [, sessionId] = runtimeMocks.sendChatViaRuntime.mock.calls[0];
        expect(sessionId).toBe('session-2');
    });

    it('cancels a pending drill_down submission when switching sessions within the 100ms delay', async () => {
        renderChatWithLanguageSwitcher();

        act(() => {
            emitFromPreview?.({
                type: 'drill_down',
                chartTitle: 'Sales',
                value: 'East',
                dimension: 'Region',
            });
        });

        fireEvent.click(screen.getByRole('button', { name: 'switch-session-2' }));

        await new Promise((resolve) => setTimeout(resolve, 220));

        expect(runtimeMocks.sendChatViaRuntime).not.toHaveBeenCalled();
        const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(textarea.value).toBe('');
    });

    it('cancels a pending navigate_back submission when switching sessions within the 100ms delay', async () => {
        renderChatWithLanguageSwitcher();

        act(() => {
            emitFromPreview?.({
                type: 'navigate_back',
                targetLevel: 'Region',
            });
        });

        fireEvent.click(screen.getByRole('button', { name: 'switch-session-2' }));

        await new Promise((resolve) => setTimeout(resolve, 220));

        expect(runtimeMocks.sendChatViaRuntime).not.toHaveBeenCalled();
        const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(textarea.value).toBe('');
    });

    it('uses the updated English translation and preserves $ tokens verbatim on drill_down after switching from zh to en', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-en' }));

        act(() => {
            emitFromPreview?.({
                type: 'drill_down',
                chartTitle: 'Revenue $$ & $&',
                value: 'Q1 $&',
                dimension: 'Region $$',
            });
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        const [sentPrompt, sessionId] = runtimeMocks.sendChatViaRuntime.mock.calls[0];
        expect(sessionId).toBe('session-1');
        expect(sentPrompt).toBe('Drill down into the details for "Q1 $&" in "Revenue $$ & $&", broken down by Region $$.');
        expect(sentPrompt).not.toContain('请下钻分析');
    });

    it('preserves literal placeholder tokens in drill_down fields without re-scanning replacements', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-en' }));

        act(() => {
            emitFromPreview?.({
                type: 'drill_down',
                chartTitle: 'Revenue {dimension}',
                value: 'Q1 {chartTitle}',
                dimension: 'Region',
            });
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        const [sentPrompt, sessionId] = runtimeMocks.sendChatViaRuntime.mock.calls[0];
        expect(sessionId).toBe('session-1');
        expect(sentPrompt).toBe('Drill down into the details for "Q1 {chartTitle}" in "Revenue {dimension}", broken down by Region.');
    });

    it('uses the updated English translation and preserves $ tokens verbatim on navigate_back after switching from zh to en', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-en' }));

        act(() => {
            emitFromPreview?.({
                type: 'navigate_back',
                targetLevel: 'Summary $$ & $&',
            });
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        const [sentPrompt, sessionId] = runtimeMocks.sendChatViaRuntime.mock.calls[0];
        expect(sessionId).toBe('session-1');
        expect(sentPrompt).toBe('Go back to the data overview for the "Summary $$ & $&" level.');
        expect(sentPrompt).not.toContain('返回查看');
    });

    it('uses the updated Chinese translation when switching back from en to zh', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-en' }));
        fireEvent.click(screen.getByRole('button', { name: 'switch-zh' }));

        act(() => {
            emitFromPreview?.({
                type: 'navigate_back',
                targetLevel: '大区 $$ & $&',
            });
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        expect(runtimeMocks.sendChatViaRuntime.mock.calls[0][0]).toBe('返回查看"大区 $$ & $&"层级的数据概览');
    });
});
