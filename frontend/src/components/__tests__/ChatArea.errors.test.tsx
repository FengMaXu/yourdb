import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DataAgentTransportError } from '@data-agent/transport';

const runtimeMocks = vi.hoisted(() => ({
    answerClarificationViaRuntime: vi.fn(),
    steerAgentViaRuntime: vi.fn(),
    stopAgentViaRuntime: vi.fn(),
    getTranscriptViaRuntime: vi.fn(async () => []),
    getSessionRunStateViaRuntime: vi.fn(async (): Promise<{
        inProgressRun: unknown;
        pendingClarification: { clarificationId: string; question: string; options: string[] } | null;
        eventSequence: number;
    }> => ({
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
    getSessionStateViaRuntime: vi.fn(async (): Promise<{
        messages: unknown[];
        inProgressRun: unknown;
        pendingClarification: { clarificationId: string; question: string; options: string[] } | null;
        eventSequence: number;
    }> => ({
        messages: [],
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    })),
}));

const chatEventMocks = vi.hoisted(() => ({
    attachRunViaRuntime: vi.fn(),
    sendChatViaRuntime: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
    currentTask: { id: 'task-1', name: 'Task 1' } as { id: string; name: string } | null,
    currentSession: { id: 'session-1', taskId: 'task-1', name: 'Session 1' } as { id: string; taskId: string; name: string } | null,
    currentTranscript: [] as unknown[],
    loadError: null as string | null,
    retryLoad: vi.fn(),
    createSession: vi.fn(),
    setCurrentTranscript: vi.fn(),
}));

const clientMocks = vi.hoisted(() => ({
    uploadWorkspaceFile: vi.fn(),
}));

vi.mock('../../api/runtime-client', () => runtimeMocks);
vi.mock('../../api/chat-events', () => chatEventMocks);
vi.mock('../../api/client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../api/client')>()),
    uploadWorkspaceFile: clientMocks.uploadWorkspaceFile,
}));
vi.mock('../../hooks/useSession', () => ({
    useSession: () => ({
        currentTask: sessionState.currentTask,
        currentSession: sessionState.currentSession,
        currentTranscript: sessionState.currentTranscript,
        loadError: sessionState.loadError,
        retryLoad: sessionState.retryLoad,
        attachedFiles: [],
        setAttachedFiles: vi.fn(),
        clearAttachedFiles: vi.fn(),
        setCurrentTranscript: sessionState.setCurrentTranscript,
        createSession: sessionState.createSession,
    }),
}));

import ChatArea from '../ChatArea';
import { LanguageProvider } from '../../context/LanguageContext';
import { PreviewProvider } from '../../context/PreviewContext';

const renderChat = (props: Parameters<typeof ChatArea>[0] = {}) => render(
    <LanguageProvider>
        <PreviewProvider>
            <ChatArea {...props} />
        </PreviewProvider>
    </LanguageProvider>,
);

describe('ChatArea error handling', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Element.prototype.scrollTo = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
        sessionState.currentTask = { id: 'task-1', name: 'Task 1' };
        sessionState.currentSession = { id: 'session-1', taskId: 'task-1', name: 'Session 1' };
        sessionState.currentTranscript = [];
        sessionState.loadError = null;
        runtimeMocks.getSessionStateViaRuntime.mockResolvedValue({
            messages: [],
            inProgressRun: null,
            pendingClarification: null,
            eventSequence: 0,
        });
    });

    it('triggers onModelNotConfigured and renders a retryable error turn on structured LLM_NOT_CONFIGURED dispatch failure', async () => {
        const onModelNotConfigured = vi.fn();
        chatEventMocks.sendChatViaRuntime.mockImplementation((
            _prompt: string,
            _onEvent: unknown,
            onError: (err: unknown) => void,
            onFinish: () => void,
        ) => {
            queueMicrotask(() => {
                onError(new DataAgentTransportError({
                    status: 422,
                    code: 'LLM_NOT_CONFIGURED',
                    message: 'Model API key is not configured',
                    retryable: false,
                }));
                onFinish();
            });
            return { cancel: vi.fn(), detach: vi.fn(), finished: Promise.resolve() };
        });

        renderChat({ onModelNotConfigured });

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Show sales' } });
        fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

        await waitFor(() => expect(onModelNotConfigured).toHaveBeenCalledTimes(1));
        expect(await screen.findByText(/Model API key is not configured/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    });

    it('includes sanitized SSE error event details in the rendered error turn', async () => {
        chatEventMocks.sendChatViaRuntime.mockImplementation((
            _prompt: string,
            onEvent: (event: Record<string, unknown>) => void,
            _onError: unknown,
            onFinish: () => void,
        ) => {
            queueMicrotask(() => {
                onEvent({ type: 'error', error: 'Database connection timed out' });
                onFinish();
            });
            return { cancel: vi.fn(), detach: vi.fn(), finished: Promise.resolve() };
        });

        renderChat();

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Show sales' } });
        fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

        expect(await screen.findByText(/Database connection timed out/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    });

    it('renders a recoverable error view with Retry instead of the empty session prompt when loadError is set', () => {
        sessionState.currentTask = null;
        sessionState.currentSession = null;
        sessionState.loadError = 'Service temporarily unavailable';

        renderChat();

        expect(screen.getByRole('alert')).toHaveTextContent('Service temporarily unavailable');
        fireEvent.click(screen.getByRole('button', { name: '重试' }));
        expect(sessionState.retryLoad).toHaveBeenCalledTimes(1);
    });

    it('shows inline error alerts when stop or steer actions fail', async () => {
        chatEventMocks.sendChatViaRuntime.mockImplementation(() => ({
            cancel: vi.fn(),
            detach: vi.fn(),
            finished: new Promise<void>(() => undefined),
        }));
        runtimeMocks.stopAgentViaRuntime.mockRejectedValueOnce(new Error('Stop failed on server'));
        runtimeMocks.steerAgentViaRuntime.mockRejectedValueOnce(new Error('Steer rejected'));

        renderChat();

        // Start a run so stop and steer controls become active
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Run analysis' } });
        fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

        await waitFor(() => expect(screen.getByRole('button', { name: '停止生成' })).toBeInTheDocument());

        // Trigger steer failure
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Focus on Q4' } });
        fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Steer rejected');

        // Trigger stop failure
        fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Stop failed on server');
    });

    it('shows inline error alert when clarification submission fails', async () => {
        runtimeMocks.getSessionRunStateViaRuntime.mockResolvedValueOnce({
            inProgressRun: null,
            pendingClarification: {
                clarificationId: 'clar-1',
                question: 'Which region?',
                options: ['East', 'West'],
            },
            eventSequence: 1,
        });
        runtimeMocks.answerClarificationViaRuntime.mockRejectedValueOnce(new Error('Clarification already settled'));

        renderChat();

        expect(await screen.findByText('Which region?')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'East' }));
        fireEvent.click(screen.getByRole('button', { name: '提交' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Clarification already settled');
    });

    it('includes server detail in inline upload error alert', async () => {
        clientMocks.uploadWorkspaceFile.mockRejectedValueOnce(new DataAgentTransportError({
            status: 413,
            code: 'WORKSPACE_FILE_TOO_LARGE',
            message: 'File exceeds the 50 MB limit',
            retryable: false,
        }));

        const { container } = renderChat();
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, {
            target: { files: [new File(['data'], 'huge.csv', { type: 'text/csv' })] },
        });

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('文件上传失败');
        expect(alert).toHaveTextContent('File exceeds the 50 MB limit');
    });
});
