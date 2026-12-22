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

vi.mock('../../hooks/useSession', () => ({
    useSession: () => ({
        currentTask: { id: 'task-1', name: 'Task' },
        currentSession: { id: 'session-1', taskId: 'task-1', name: 'Session' },
        currentTranscript: [{ id: 'u1', role: 'user', content: 'Revenue overview' }],
        attachedFiles: [],
        setAttachedFiles: vi.fn(),
        setCurrentTranscript: vi.fn(),
        clearAttachedFiles: vi.fn(),
        createSession: vi.fn(),
    }),
}));

import ChatArea from '../ChatArea';
import { LanguageProvider, useLanguage } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';

const LanguageSwitcher = () => {
    const { setLanguage } = useLanguage();
    return (
        <div>
            <button type="button" onClick={() => setLanguage('en')}>switch-en</button>
            <button type="button" onClick={() => setLanguage('zh')}>switch-zh</button>
        </div>
    );
};

const renderChatWithLanguageSwitcher = () => render(
    <LanguageProvider>
        <PreviewProvider>
            <LanguageSwitcher />
            <ChatArea />
        </PreviewProvider>
    </LanguageProvider>,
);

describe('ChatArea postMessage drill-down and navigate-back localization', () => {
    beforeEach(() => {
        localStorage.setItem('yourdb_lang', 'zh');
        runtimeMocks.sendChatViaRuntime.mockClear();
        runtimeMocks.steerAgentViaRuntime.mockClear();
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    afterEach(() => {
        localStorage.removeItem('yourdb_lang');
    });

    it('uses the updated English translation and preserves $ tokens verbatim on drill_down after switching from zh to en', async () => {
        renderChatWithLanguageSwitcher();

        fireEvent.click(screen.getByRole('button', { name: 'switch-en' }));

        act(() => {
            window.dispatchEvent(new MessageEvent('message', {
                data: {
                    type: 'drill_down',
                    chartTitle: 'Revenue $$ & $&',
                    value: 'Q1 $&',
                    dimension: 'Region $$',
                },
            }));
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
            window.dispatchEvent(new MessageEvent('message', {
                data: {
                    type: 'drill_down',
                    chartTitle: 'Revenue {dimension}',
                    value: 'Q1 {chartTitle}',
                    dimension: 'Region',
                },
            }));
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
            window.dispatchEvent(new MessageEvent('message', {
                data: {
                    type: 'navigate_back',
                    targetLevel: 'Summary $$ & $&',
                },
            }));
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
            window.dispatchEvent(new MessageEvent('message', {
                data: {
                    type: 'navigate_back',
                    targetLevel: '大区 $$ & $&',
                },
            }));
        });

        await waitFor(() => {
            expect(runtimeMocks.sendChatViaRuntime).toHaveBeenCalledTimes(1);
        });

        expect(runtimeMocks.sendChatViaRuntime.mock.calls[0][0]).toBe('返回查看"大区 $$ & $&"层级的数据概览');
    });
});
