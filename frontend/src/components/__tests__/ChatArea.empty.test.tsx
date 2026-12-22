import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

const calls = vi.hoisted(() => ({ sent: [] as { prompt: string; attachments: readonly string[] | undefined }[] }));

// Mocks as in ChatArea.attachments.test.tsx: one empty session, nothing sent.

vi.mock('../../api/runtime-client', () => ({
    answerClarificationViaRuntime: vi.fn(),
    getConfigViaRuntime: vi.fn(async () => ({})),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
    testDbViaRuntime: vi.fn(async () => ({ success: false, message: '' })),
    getTranscriptViaRuntime: vi.fn(async () => []),
    getSessionRunStateViaRuntime: vi.fn(async () => ({ inProgressRun: null, pendingClarification: null, eventSequence: 0 })),
    getSessionStateViaRuntime: vi.fn(async () => ({ messages: [], inProgressRun: null, pendingClarification: null, eventSequence: 0 })),
}));

vi.mock('../../api/chat-events', () => ({
    attachRunViaRuntime: vi.fn(),
    sendChatViaRuntime: vi.fn((prompt: string, _onEvent: unknown, _onError: unknown, _onFinish: unknown, _sessionId: unknown, _stream: unknown, attachments?: readonly string[]) => {
        calls.sent.push({ prompt, attachments });
        return { cancel: vi.fn(), detach: vi.fn(), finished: new Promise<void>(() => undefined) };
    }),
}));

vi.mock('../../api/client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../api/client')>()),
    uploadWorkspaceFile: vi.fn(async (file: File) => {
        if (file.name === 'broken.csv') throw new Error('Failed to upload file');
        return { filename: file.name, session_id: 'session-1', relative_path: file.name, size: file.size };
    }),
}));

vi.mock('../../hooks/useSession', () => ({
    useSession: () => {
        const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
        return {
            currentTask: { id: 'task-1', name: 'Task' },
            currentSession: { id: 'session-1', taskId: 'task-1', name: 'Session' },
            currentTranscript: [],
            attachedFiles,
            setAttachedFiles,
            clearAttachedFiles: () => setAttachedFiles([]),
            setCurrentTranscript: vi.fn(),
            createSession: vi.fn(),
        };
    },
}));

import ChatArea from '../ChatArea';
import { getConfigViaRuntime, getSessionRunStateViaRuntime, testDbViaRuntime } from '../../api/runtime-client';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';
import { ReadinessProvider, useReadiness } from '../../hooks/useReadiness';

describe('ChatArea empty session', () => {
    beforeEach(() => {
        calls.sent = [];
        localStorage.clear();
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
    });

    it('offers starter questions that fill the input without sending', async () => {
        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);
        expect(screen.getByRole('heading', { name: '想从数据里了解什么？' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /生成一张本月经营概况看板/ }));
        await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('生成一张本月经营概况看板'));
        expect(screen.getByRole('textbox')).toHaveFocus();
        expect(calls.sent).toEqual([]);
    });

    it('shows the setup checklist first and keeps the examples locked until it is done', async () => {
        // The runtime mock cannot read settings, so both steps stay unticked.
        const onStartSetup = vi.fn();
        render(
            <LanguageProvider>
                <PreviewProvider>
                    <ReadinessProvider onOpenSettings={vi.fn()}>
                        <ChatArea onStartSetup={onStartSetup} />
                    </ReadinessProvider>
                </PreviewProvider>
            </LanguageProvider>,
        );
        expect(await screen.findByRole('heading', { name: '提问前还需要两样东西' })).toBeInTheDocument();
        expect(screen.getByText('示例问题（完成上面两步后可用）')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /生成一张本月经营概况看板/ })).toBeDisabled();

        // Requirement 1: empty sessions must not auto-scroll past SetupChecklist.
        expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();

        // Requirement 3: composer textarea, upload button, and send button are disabled while !setupDone.
        const textarea = screen.getByPlaceholderText('请先完成上方配置再开始提问...');
        expect(textarea).toBeDisabled();
        expect(screen.getByRole('button', { name: '上传并附加文件' })).toBeDisabled();
        expect(screen.getByRole('button', { name: '发送消息' })).toBeDisabled();

        // Requirement 4: checklist actions route to the inline setup drawer callback.
        fireEvent.click(screen.getByRole('button', { name: '配置' }));
        expect(onStartSetup).toHaveBeenCalledWith('model');
        fireEvent.click(screen.getByRole('button', { name: '连接数据库' }));
        expect(onStartSetup).toHaveBeenCalledWith('database');
    });

    it('exposes a persistent accessible name on the primary chat composer before and after typing', () => {
        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

        const composer = screen.getByRole('textbox', { name: '对话消息' });
        expect(composer).toBeEnabled();

        fireEvent.change(composer, { target: { value: '上个月销售额' } });
        expect(screen.getByRole('textbox', { name: '对话消息' })).toHaveValue('上个月销售额');
    });

    it('keeps the primary chat composer accessible name when locked by a pending clarification', async () => {
        vi.mocked(getSessionRunStateViaRuntime).mockResolvedValueOnce({
            inProgressRun: null,
            pendingClarification: {
                clarificationId: 'c-1',
                question: '按哪个口径统计？',
                options: ['累计', '当月'],
            },
            eventSequence: 1,
        });

        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

        const composer = screen.getByRole('textbox', { name: '对话消息' });
        await waitFor(() => expect(composer).toBeDisabled());
        expect(screen.getByRole('textbox', { name: '对话消息' })).toBeDisabled();
        expect(composer).toHaveAttribute('placeholder', '请先在上方澄清卡片中选择或输入回答...');
    });

    it('focuses the composer and clears the setup-locked placeholder once setup completes', async () => {
        vi.mocked(getConfigViaRuntime)
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({ api_key: 'sk-test', driver: 'sqlite', database: 'sales.sqlite' });
        vi.mocked(testDbViaRuntime).mockResolvedValueOnce({ success: true, message: '' });

        const RecheckTrigger = () => {
            const { recheck } = useReadiness();
            return <button type="button" onClick={recheck}>recheck-setup</button>;
        };

        render(
            <LanguageProvider>
                <PreviewProvider>
                    <ReadinessProvider onOpenSettings={vi.fn()}>
                        <RecheckTrigger />
                        <ChatArea />
                    </ReadinessProvider>
                </PreviewProvider>
            </LanguageProvider>,
        );

        const composer = screen.getByRole('textbox', { name: '对话消息' });
        await waitFor(() => {
            expect(composer).toBeDisabled();
            expect(composer).toHaveAttribute('placeholder', '请先完成上方配置再开始提问...');
        });

        fireEvent.click(screen.getByRole('button', { name: 'recheck-setup' }));

        await waitFor(() => {
            expect(composer).toBeEnabled();
            expect(composer).toHaveAttribute('placeholder', '在这里输入您的问题或请求...');
            expect(composer).toHaveFocus();
        });
    });

    it('localizes the primary chat composer accessible name in English', () => {
        localStorage.setItem('app_language', 'en');
        render(<LanguageProvider><PreviewProvider><ChatArea /></PreviewProvider></LanguageProvider>);

        const composer = screen.getByRole('textbox', { name: 'Chat message' });
        fireEvent.change(composer, { target: { value: 'Top 10 categories' } });
        expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveValue('Top 10 categories');
    });
});
