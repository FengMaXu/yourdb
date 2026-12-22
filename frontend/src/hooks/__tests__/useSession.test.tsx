import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import { SessionProvider, useSession } from '../useSession';

const runtime = vi.hoisted(() => ({
    createSessionViaRuntime: vi.fn(),
    createTaskWithIdViaRuntime: vi.fn(),
    deleteSessionViaRuntime: vi.fn(),
    deleteTaskViaRuntime: vi.fn(),
    getSessionStateViaRuntime: vi.fn(),
    getTranscriptViaRuntime: vi.fn(),
    listSessionsViaRuntime: vi.fn(),
    listTasksViaRuntime: vi.fn(),
    prepareSessionViaRuntime: vi.fn(),
    renameSessionViaRuntime: vi.fn(),
    renameTaskViaRuntime: vi.fn(),
    subscribeRuntimeEvents: vi.fn(),
    /** The listener SessionProvider subscribed with, so a test can deliver events to it. */
    listener: undefined as ((envelope: unknown) => void) | undefined,
}));

const toastMock = vi.hoisted(() => ({
    error: vi.fn(),
    success: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('../../api/runtime-client', () => runtime);

const wrapper = ({ children }: { children: ReactNode }) => (
    <LanguageProvider>
        <SessionProvider>{children}</SessionProvider>
    </LanguageProvider>
);

const firstPrompt = {
    id: 'user-1',
    role: 'user' as const,
    content: '## **Quarterly sales**\nreport',
};

beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    runtime.listTasksViaRuntime.mockResolvedValue([
        { id: 'task-1', name: 'Sales', createdAt: 0, updatedAt: 0 },
    ]);
    runtime.listSessionsViaRuntime.mockResolvedValue([
        { id: 'session-1', taskId: 'task-1', name: 'New session' },
    ]);
    runtime.getSessionStateViaRuntime.mockResolvedValue({
        messages: [],
        inProgressRun: null,
        pendingClarification: null,
        eventSequence: 0,
    });
    runtime.getTranscriptViaRuntime.mockResolvedValue([]);
    runtime.createTaskWithIdViaRuntime.mockResolvedValue({ id: 'task-runtime', name: 'New task' });
    runtime.createSessionViaRuntime.mockResolvedValue({ id: 'session-runtime', taskId: 'task-runtime', name: 'New session', createdAt: 1 });
    runtime.prepareSessionViaRuntime.mockResolvedValue(undefined);
    runtime.renameSessionViaRuntime.mockResolvedValue(undefined);
    runtime.listener = undefined;
    runtime.subscribeRuntimeEvents.mockImplementation((listener: (envelope: unknown) => void) => {
        runtime.listener = listener;
        return () => { runtime.listener = undefined; };
    });
});

describe('SessionProvider conversations from elsewhere', () => {
    it('lists a session a phone started, without a reload', async () => {
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(runtime.listener).toBeDefined());
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-1', taskId: 'task-1', name: 'New session' },
            { id: 'session-phone', taskId: 'task-1', name: 'From Feishu' },
        ]);

        act(() => runtime.listener!({ sessionId: 'session-phone', event: { type: 'agent.message_started', messageId: 'm1' } }));

        await waitFor(() => expect(result.current.sessions.map((session) => session.id)).toContain('session-phone'));
        expect(result.current.runActivity).toMatchObject({ sessionId: 'session-phone', phase: 'started' });
    });

    it('reports a run that finished in the open session and ignores streamed text', async () => {
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));
        await waitFor(() => expect(runtime.listener).toBeDefined());

        act(() => runtime.listener!({ sessionId: 'session-1', event: { type: 'agent.text_delta', delta: 'x' } }));
        expect(result.current.runActivity).toBeNull();

        act(() => runtime.listener!({ sessionId: 'session-1', event: { type: 'agent.completed', outcome: 'completed' } }));
        expect(result.current.runActivity).toMatchObject({ sessionId: 'session-1', phase: 'finished' });
        expect(runtime.listSessionsViaRuntime).toHaveBeenCalledTimes(1);
    });
});

describe('SessionProvider runtime identities', () => {
    it('uses the IDs returned by the Runtime for newly created tasks and sessions', async () => {
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-1'));

        await act(async () => {
            await result.current.createTask();
        });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-runtime'));
        expect(window.localStorage.getItem('data-agent:current-task')).toBe('task-runtime');
        // A new task opens straight into a session.
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-runtime'));
        expect(runtime.createSessionViaRuntime).toHaveBeenCalledWith('task-runtime', expect.any(String));

        await act(async () => {
            await result.current.createSession('task-runtime');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-runtime'));
        expect(result.current.currentSession?.taskId).toBe('task-runtime');
        expect(window.localStorage.getItem('data-agent:current-session')).toBe('session-runtime');
    });
});

describe('SessionProvider first use', () => {
    it('opens one task and one session when there is nothing yet', async () => {
        runtime.listTasksViaRuntime.mockResolvedValue([]);
        runtime.listSessionsViaRuntime.mockResolvedValue([]);
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current?.currentSession?.id).toBe('session-runtime'));
        expect(result.current.currentTask?.id).toBe('task-runtime');
        expect(runtime.createTaskWithIdViaRuntime).toHaveBeenCalledTimes(1);
        expect(runtime.createSessionViaRuntime).toHaveBeenCalledTimes(1);
    });

    it('creates nothing when the task list could not be read', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockRejectedValue(new Error('offline'));
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current).not.toBeNull());
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(runtime.createTaskWithIdViaRuntime).not.toHaveBeenCalled();
    });

    it('leaves existing work alone', async () => {
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current?.currentSession?.id).toBe('session-1'));
        expect(runtime.createTaskWithIdViaRuntime).not.toHaveBeenCalled();
    });
});

describe('SessionProvider automatic session titles', () => {
    it('renames from the first user message once, across later turns', async () => {
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        act(() => {
            result.current.setCurrentTranscript('session-1', [firstPrompt]);
        });
        await waitFor(() => expect(runtime.renameSessionViaRuntime).toHaveBeenCalledWith(
            'session-1',
            'Quarterly sales report',
        ));

        act(() => {
            result.current.setCurrentTranscript('session-1', [
                firstPrompt,
                { id: 'user-2', role: 'user', content: 'A later question' },
            ]);
        });
        expect(runtime.renameSessionViaRuntime).toHaveBeenCalledTimes(1);
    });

    it('keeps the local title and transcript flow when rename fails', async () => {
        runtime.renameSessionViaRuntime.mockRejectedValueOnce(new Error('metadata unavailable'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        expect(() => act(() => {
            result.current.setCurrentTranscript('session-1', [firstPrompt]);
        })).not.toThrow();
        await waitFor(() => expect(warn).toHaveBeenCalledWith(
            'Failed to rename session:',
            expect.any(Error),
        ));
        expect(result.current.currentSession?.name).toBe('Quarterly sales report');
        expect(result.current.currentTranscript).toEqual([firstPrompt]);
        warn.mockRestore();
    });
});

describe('SessionProvider per-session attached files', () => {
    it('updates the targeted session attachments functionally even after switching to another session', async () => {
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-1', name: 'Session A' },
            { id: 'session-b', taskId: 'task-1', name: 'Session B' },
        ]);

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));

        act(() => {
            result.current.setAttachedFiles(['reports/shared.md', 'notes_a.txt']);
        });
        expect(result.current.attachedFiles).toEqual(['reports/shared.md', 'notes_a.txt']);

        act(() => {
            result.current.switchSession('session-b');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));

        act(() => {
            result.current.setAttachedFiles(['reports/shared.md']);
        });
        expect(result.current.attachedFiles).toEqual(['reports/shared.md']);

        // Remove deleted file from session-a while session-b is active
        act(() => {
            result.current.setAttachedFiles(
                (prev) => prev.filter((item) => item !== 'reports/shared.md'),
                'session-a',
            );
        });
        expect(result.current.attachedFiles).toEqual(['reports/shared.md']);

        act(() => {
            result.current.switchSession('session-a');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));
        expect(result.current.attachedFiles).toEqual(['notes_a.txt']);
    });
});

describe('SessionProvider error handling and rollback', () => {
    it('surfaces loadError when bootstrap fails and recovers via retryLoad', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockRejectedValueOnce(new Error('backend unreachable'));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.loadError).toBe('backend unreachable'));

        runtime.listTasksViaRuntime.mockResolvedValueOnce([
            { id: 'task-1', name: 'Sales', createdAt: 0, updatedAt: 0 },
        ]);
        await act(async () => {
            await result.current.retryLoad();
        });

        expect(result.current.loadError).toBeNull();
        expect(result.current.currentTask?.id).toBe('task-1');
        expect(result.current.currentSession?.id).toBe('session-1');
    });

    it('returns false and shows an error toast when createTask fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.createTaskWithIdViaRuntime.mockRejectedValueOnce(new Error('disk full'));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-1'));

        let created = true;
        await act(async () => {
            created = await result.current.createTask();
        });

        expect(created).toBe(false);
        expect(result.current.tasks).toHaveLength(1);
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('disk full'), expect.any(Object));
    });

    it('rolls back optimistic state and shows an error toast when deleteSession fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.deleteSessionViaRuntime.mockRejectedValueOnce(new Error('delete rejected'));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        await act(async () => {
            await result.current.deleteSession('session-1');
        });

        await waitFor(() => expect(result.current.sessions.map((s) => s.id)).toEqual(['session-1']));
        expect(result.current.currentSession?.id).toBe('session-1');
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('delete rejected'), expect.any(Object));
    });

    it('rolls back optimistic state and shows an error toast when deleteTask fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.deleteTaskViaRuntime.mockRejectedValueOnce(new Error('task locked'));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-1'));

        await act(async () => {
            await result.current.deleteTask('task-1');
        });

        await waitFor(() => expect(result.current.tasks.map((t) => t.id)).toEqual(['task-1']));
        expect(result.current.currentTask?.id).toBe('task-1');
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('task locked'), expect.any(Object));
    });

    it('rolls back optimistic state when updateTaskName or updateSessionName fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.renameTaskViaRuntime.mockRejectedValueOnce(new Error('rename task failed'));
        runtime.renameSessionViaRuntime.mockRejectedValueOnce(new Error('rename session failed'));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        await act(async () => {
            await result.current.updateTaskName('task-1', 'Updated Task');
        });
        await waitFor(() => expect(result.current.currentTask?.name).toBe('Sales'));
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('rename task failed'), expect.any(Object));

        await act(async () => {
            await result.current.updateSessionName('session-1', 'Updated Session');
        });
        await waitFor(() => expect(result.current.currentSession?.name).toBe('新会话'));
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('rename session failed'), expect.any(Object));
    });

    it('rolls back current session when switchSession fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-1', taskId: 'task-1', name: 'Session 1' },
            { id: 'session-2', taskId: 'task-1', name: 'Session 2' },
        ]);
        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        runtime.getSessionStateViaRuntime.mockRejectedValueOnce(new Error('session access denied'));

        await act(async () => {
            await result.current.switchSession('session-2');
        });

        await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('session access denied'), expect.any(Object)));
        expect(result.current.currentSession?.id).toBe('session-1');
    });

    it('preserves concurrent changes and current selection when a delayed deleteTask rejects', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
            { id: 'task-b', name: 'Task B', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-b', name: 'Session B' },
        ]);

        let rejectDeleteTask!: (reason?: unknown) => void;
        runtime.deleteTaskViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteTask = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-a'));
        expect(result.current.currentSession?.id).toBe('session-a');

        act(() => {
            result.current.deleteTask('task-b');
        });
        expect(result.current.tasks.map((task) => task.id)).toEqual(['task-a']);

        // Mutate Task A while Task B deletion is still in flight.
        act(() => {
            result.current.setAttachedFiles(['new.csv']);
            result.current.setCurrentTranscript('session-a', [firstPrompt]);
        });
        expect(result.current.attachedFiles).toEqual(['new.csv']);
        expect(result.current.currentTranscript).toEqual([firstPrompt]);

        await act(async () => {
            rejectDeleteTask(new Error('task locked'));
        });

        await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['task-a', 'task-b']));
        expect(result.current.sessions.map((session) => session.id)).toEqual(['session-a', 'session-b']);
        expect(result.current.currentTask?.id).toBe('task-a');
        expect(result.current.currentSession?.id).toBe('session-a');
        expect(result.current.attachedFiles).toEqual(['new.csv']);
        expect(result.current.currentTranscript).toEqual([firstPrompt]);
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('task locked'), expect.any(Object));
    });

    it('preserves concurrent changes and selection when a delayed deleteSession rejects', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-1', taskId: 'task-a', name: 'Session 1' },
            { id: 'session-2', taskId: 'task-a', name: 'Session 2' },
        ]);
        runtime.createSessionViaRuntime.mockResolvedValueOnce({
            id: 'session-3',
            taskId: 'task-a',
            name: 'Session 3',
            createdAt: 2,
        });

        let rejectDeleteSession!: (reason?: unknown) => void;
        runtime.deleteSessionViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteSession = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));

        act(() => {
            result.current.deleteSession('session-2');
        });
        expect(result.current.sessions.map((session) => session.id)).toEqual(['session-1']);

        // Create and select a new session and attach a file while session-2 deletion is still pending.
        await act(async () => {
            await result.current.createSession('task-a');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-3'));
        act(() => {
            result.current.setAttachedFiles(['report.csv']);
        });

        await act(async () => {
            rejectDeleteSession(new Error('session busy'));
        });

        await waitFor(() => expect(result.current.sessions.map((session) => session.id)).toContain('session-2'));
        expect(result.current.sessions.map((session) => session.id)).toContain('session-3');
        expect(result.current.currentSession?.id).toBe('session-3');
        expect(result.current.attachedFiles).toEqual(['report.csv']);
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('session busy'), expect.any(Object));
    });

    it('keeps user selection when deleting current task A auto-switches to B and user selects C then B before delete rejects', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
            { id: 'task-b', name: 'Task B', createdAt: 0, updatedAt: 0 },
            { id: 'task-c', name: 'Task C', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-b', name: 'Session B' },
            { id: 'session-c', taskId: 'task-c', name: 'Session C' },
        ]);

        let rejectDeleteTask!: (reason?: unknown) => void;
        runtime.deleteTaskViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteTask = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-a'));

        // Delete current task A -> auto-switches to B.
        act(() => {
            result.current.deleteTask('task-a');
        });
        expect(result.current.currentTask?.id).toBe('task-b');
        expect(result.current.currentSession?.id).toBe('session-b');

        // User explicitly switches to C, then switches back to B.
        await act(async () => {
            result.current.switchTask('task-c');
        });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-c'));

        await act(async () => {
            result.current.switchTask('task-b');
        });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-b'));

        // Delayed delete of A rejects -> A is restored, but selection stays on B.
        await act(async () => {
            rejectDeleteTask(new Error('task locked'));
        });

        await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['task-a', 'task-b', 'task-c']));
        expect(result.current.currentTask?.id).toBe('task-b');
        expect(result.current.currentSession?.id).toBe('session-b');
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('task locked'), expect.any(Object));
    });

    it('restores original task A when deleting current task A rejects with no subsequent user selection', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
            { id: 'task-b', name: 'Task B', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-b', name: 'Session B' },
        ]);

        let rejectDeleteTask!: (reason?: unknown) => void;
        runtime.deleteTaskViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteTask = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-a'));

        act(() => {
            result.current.deleteTask('task-a');
        });
        expect(result.current.currentTask?.id).toBe('task-b');

        await act(async () => {
            rejectDeleteTask(new Error('task locked'));
        });

        await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['task-a', 'task-b']));
        expect(result.current.currentTask?.id).toBe('task-a');
        expect(result.current.currentSession?.id).toBe('session-a');
    });

    it('keeps user selection when deleting current session A auto-switches to B and user selects C then B before delete rejects', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-a', name: 'Session B' },
            { id: 'session-c', taskId: 'task-a', name: 'Session C' },
        ]);

        let rejectDeleteSession!: (reason?: unknown) => void;
        runtime.deleteSessionViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteSession = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));

        // Delete current session A -> auto-switches to B.
        await act(async () => {
            result.current.deleteSession('session-a');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));

        // User explicitly switches to C, then switches back to B.
        await act(async () => {
            result.current.switchSession('session-c');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-c'));

        await act(async () => {
            result.current.switchSession('session-b');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));

        // Delayed delete of A rejects -> A is restored, but selection stays on B.
        await act(async () => {
            rejectDeleteSession(new Error('session busy'));
        });

        await waitFor(() => expect(result.current.sessions.map((session) => session.id)).toEqual(['session-a', 'session-b', 'session-c']));
        expect(result.current.currentSession?.id).toBe('session-b');
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('session busy'), expect.any(Object));
    });

    it('restores original session A when deleting current session A rejects with no subsequent user selection', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-a', name: 'Session B' },
        ]);

        let rejectDeleteSession!: (reason?: unknown) => void;
        runtime.deleteSessionViaRuntime.mockImplementationOnce(
            () => new Promise((_resolve, reject) => { rejectDeleteSession = reject; }),
        );

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));

        await act(async () => {
            result.current.deleteSession('session-a');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));

        await act(async () => {
            rejectDeleteSession(new Error('session busy'));
        });

        await waitFor(() => expect(result.current.sessions.map((session) => session.id)).toEqual(['session-a', 'session-b']));
        expect(result.current.currentSession?.id).toBe('session-a');
    });
});

describe('SessionProvider initialSessionState and LRU cache', () => {
    it('exposes initialSessionState on initial load and uncached switches, and clears it on cached switches', async () => {
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-1', name: 'Session A' },
            { id: 'session-b', taskId: 'task-1', name: 'Session B' },
        ]);
        runtime.getSessionStateViaRuntime.mockImplementation(async (sessionId: string) => ({
            messages: [{ id: `u-${sessionId}`, role: 'user', content: `hello ${sessionId}` }],
            inProgressRun: sessionId === 'session-b' ? { runId: 'run-b', startedAt: 10 } : null,
            pendingClarification: null,
            eventSequence: sessionId === 'session-b' ? 12 : 3,
            eventInstance: 'inst-1',
        }));

        const { result } = renderHook(() => useSession(), { wrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(1);
        expect(result.current.initialSessionState).toMatchObject({
            sessionId: 'session-a',
            state: { inProgressRun: null, eventSequence: 3, eventInstance: 'inst-1' },
        });

        // Uncached switch to session-b fetches full state once and exposes it.
        act(() => result.current.switchSession('session-b'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(2);
        expect(result.current.initialSessionState).toMatchObject({
            sessionId: 'session-b',
            state: { inProgressRun: { runId: 'run-b', startedAt: 10 }, eventSequence: 12, eventInstance: 'inst-1' },
        });

        // Cached switch back to session-a does not refetch and clears initialSessionState.
        act(() => result.current.switchSession('session-a'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(2);
        expect(result.current.initialSessionState).toBeNull();
        expect(result.current.currentTranscript[0]?.content).toBe('hello session-a');
    });

    it('evicts the least recently used inactive session past the LRU limit and reloads it on revisit', async () => {
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-1', taskId: 'task-1', name: 'S1' },
            { id: 'session-2', taskId: 'task-1', name: 'S2' },
            { id: 'session-3', taskId: 'task-1', name: 'S3' },
            { id: 'session-4', taskId: 'task-1', name: 'S4' },
        ]);
        runtime.getSessionStateViaRuntime.mockImplementation(async (sessionId: string) => ({
            messages: [{ id: `u-${sessionId}`, role: 'user', content: `msg-${sessionId}` }],
            inProgressRun: null,
            pendingClarification: null,
            eventSequence: 1,
        }));

        const smallCacheWrapper = ({ children }: { children: ReactNode }) => (
            <LanguageProvider>
                <SessionProvider transcriptCacheLimit={2}>{children}</SessionProvider>
            </LanguageProvider>
        );

        const { result } = renderHook(() => useSession(), { wrapper: smallCacheWrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(1);

        // Cache: [session-1, session-2]
        act(() => result.current.switchSession('session-2'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-2'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(2);

        // Cache: [session-2, session-3] -> session-1 evicted
        act(() => result.current.switchSession('session-3'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-3'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(3);

        // Revisiting cached session-2 does not refetch and promotes session-2
        act(() => result.current.switchSession('session-2'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-2'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(3);

        // Revisiting evicted session-1 reloads cleanly from runtime
        act(() => result.current.switchSession('session-1'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-1'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(4);
        expect(result.current.currentTranscript[0]?.content).toBe('msg-session-1');
    });

    it('invalidates an in-flight uncached switch when creating a new session and ignores stale responses', async () => {
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-1', name: 'Session A' },
            { id: 'session-b', taskId: 'task-1', name: 'Session B' },
        ]);
        runtime.createSessionViaRuntime.mockResolvedValueOnce({
            id: 'session-c',
            taskId: 'task-1',
            name: 'Session C',
            createdAt: 2,
        });

        let resolveStaleB!: (value: {
            messages: Array<{ id: string; role: 'user'; content: string }>;
            inProgressRun: null;
            pendingClarification: null;
            eventSequence: number;
        }) => void;
        let bFetchCount = 0;
        runtime.getSessionStateViaRuntime.mockImplementation((sessionId: string) => {
            if (sessionId === 'session-b') {
                bFetchCount += 1;
                if (bFetchCount === 1) {
                    return new Promise((resolve) => { resolveStaleB = resolve; });
                }
                return Promise.resolve({
                    messages: [{ id: 'u-b-fresh', role: 'user', content: 'fresh-b' }],
                    inProgressRun: null,
                    pendingClarification: null,
                    eventSequence: 2,
                });
            }
            return Promise.resolve({
                messages: [{ id: `u-${sessionId}`, role: 'user', content: `msg-${sessionId}` }],
                inProgressRun: null,
                pendingClarification: null,
                eventSequence: 1,
            });
        });

        const limitOneWrapper = ({ children }: { children: ReactNode }) => (
            <LanguageProvider>
                <SessionProvider transcriptCacheLimit={1}>{children}</SessionProvider>
            </LanguageProvider>
        );

        const { result } = renderHook(() => useSession(), { wrapper: limitOneWrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));

        // Start loading uncached session-b, then create session-c before session-b resolves.
        act(() => result.current.switchSession('session-b'));
        await waitFor(() => expect(resolveStaleB).toBeDefined());

        await act(async () => {
            await result.current.createSession('task-1');
        });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-c'));
        act(() => {
            result.current.setCurrentTranscript('session-c', [{ id: 'u-c', role: 'user', content: 'draft-c' }]);
        });

        // Stale session-b response arrives late: must not hijack selection or pollute cache.
        await act(async () => {
            resolveStaleB({
                messages: [{ id: 'u-b-stale', role: 'user', content: 'stale-b' }],
                inProgressRun: null,
                pendingClarification: null,
                eventSequence: 1,
            });
        });

        expect(result.current.currentSession?.id).toBe('session-c');
        expect(result.current.initialSessionState).toBeNull();
        expect(result.current.currentTranscript).toEqual([{ id: 'u-c', role: 'user', content: 'draft-c' }]);

        // Switching to session-b now must fetch fresh data rather than reading stale-b from cache.
        act(() => result.current.switchSession('session-b'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));
        expect(bFetchCount).toBe(2);
        expect(result.current.currentTranscript[0]?.content).toBe('fresh-b');
    });

    it('reloads an LRU-evicted session when deleting the current task auto-switches to another task', async () => {
        runtime.listTasksViaRuntime.mockResolvedValue([
            { id: 'task-a', name: 'Task A', createdAt: 0, updatedAt: 0 },
            { id: 'task-b', name: 'Task B', createdAt: 0, updatedAt: 0 },
        ]);
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-a', name: 'Session A' },
            { id: 'session-b', taskId: 'task-b', name: 'Session B' },
        ]);
        runtime.deleteTaskViaRuntime.mockResolvedValue(undefined);
        runtime.getSessionStateViaRuntime.mockImplementation(async (sessionId: string) => ({
            messages: [{ id: `u-${sessionId}`, role: 'user', content: `msg-${sessionId}` }],
            inProgressRun: null,
            pendingClarification: null,
            eventSequence: 1,
        }));

        const limitOneWrapper = ({ children }: { children: ReactNode }) => (
            <LanguageProvider>
                <SessionProvider transcriptCacheLimit={1}>{children}</SessionProvider>
            </LanguageProvider>
        );

        const { result } = renderHook(() => useSession(), { wrapper: limitOneWrapper });
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-a'));
        expect(result.current.currentTranscript[0]?.content).toBe('msg-session-a');

        // Viewing task-b evicts session-a under cache limit 1.
        act(() => result.current.switchTask('task-b'));
        await waitFor(() => expect(result.current.currentTask?.id).toBe('task-b'));
        expect(result.current.currentTranscript[0]?.content).toBe('msg-session-b');
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(2);

        // Deleting task-b auto-switches to task-a and reloads evicted session-a.
        act(() => result.current.deleteTask('task-b'));
        expect(result.current.currentTask?.id).toBe('task-a');
        expect(result.current.currentSession?.id).toBe('session-a');
        await waitFor(() => expect(result.current.currentTranscript[0]?.content).toBe('msg-session-a'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(3);
    });

    it('reloads an LRU-evicted sibling session when deleting the current session auto-switches', async () => {
        runtime.listSessionsViaRuntime.mockResolvedValue([
            { id: 'session-a', taskId: 'task-1', name: 'Session A' },
            { id: 'session-b', taskId: 'task-1', name: 'Session B' },
        ]);
        runtime.deleteSessionViaRuntime.mockResolvedValue(undefined);
        runtime.getSessionStateViaRuntime.mockImplementation(async (sessionId: string) => ({
            messages: [{ id: `u-${sessionId}`, role: 'user', content: `msg-${sessionId}` }],
            inProgressRun: null,
            pendingClarification: null,
            eventSequence: 1,
        }));

        const limitOneWrapper = ({ children }: { children: ReactNode }) => (
            <LanguageProvider>
                <SessionProvider transcriptCacheLimit={1}>{children}</SessionProvider>
            </LanguageProvider>
        );

        const { result } = renderHook(() => useSession(), { wrapper: limitOneWrapper });
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-a'));
        expect(result.current.currentTranscript[0]?.content).toBe('msg-session-a');

        // Viewing session-b evicts session-a under cache limit 1.
        act(() => result.current.switchSession('session-b'));
        await waitFor(() => expect(result.current.currentSession?.id).toBe('session-b'));
        expect(result.current.currentTranscript[0]?.content).toBe('msg-session-b');

        // Deleting session-b auto-switches to session-a and reloads evicted session-a.
        act(() => result.current.deleteSession('session-b'));
        expect(result.current.currentSession?.id).toBe('session-a');
        await waitFor(() => expect(result.current.currentTranscript[0]?.content).toBe('msg-session-a'));
        expect(runtime.getSessionStateViaRuntime).toHaveBeenCalledTimes(3);
    });
});
