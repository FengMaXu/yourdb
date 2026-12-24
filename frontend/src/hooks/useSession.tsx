import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { toast as notify } from 'sonner';
import {
    type SessionSnapshotMessage,
} from '../api/client';
import { createTaskWithIdViaRuntime, getSessionStateViaRuntime, prepareSessionViaRuntime, subscribeRuntimeEvents, type RuntimeSessionState, type RuntimeTranscriptMessage } from '../api/runtime-client';
import { createSessionViaRuntime, deleteSessionViaRuntime, deleteTaskViaRuntime, listSessionsViaRuntime, listTasksViaRuntime, renameSessionViaRuntime, renameTaskViaRuntime } from '../api/runtime-client';
import { translate, useLanguage } from '../context/LanguageContext';
import { cleanSessionTitle } from '../utils/session-title';
import { getErrorMessage } from '../utils/errors';
import { DEFAULT_TRANSCRIPT_CACHE_LIMIT, deleteCachedTranscripts, setCachedTranscript, touchCachedTranscript } from './transcript-cache';

export interface Task {
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
}

export interface Session {
    id: string;
    taskId: string;
    name: string;
    createdAt: string;
    updatedAt?: string;
}

const CURRENT_TASK_STORAGE_KEY = 'data-agent:current-task';
const CURRENT_SESSION_STORAGE_KEY = 'data-agent:current-session';
const DEFAULT_TASK_NAMES = new Set(['New task', 'New Task', translate('zh', 'task.new')]);
const DEFAULT_SESSION_NAMES = new Set(['New session', 'New Session', translate('zh', 'session.new')]);

type SessionTranscriptStore = Map<string, SessionSnapshotMessage[]>;
type SessionAttachedFilesStore = Record<string, string[]>;

export interface InitialSessionState {
    readonly sessionId: string;
    readonly state: RuntimeSessionState;
}

function normalizeTranscriptMessages(messages: RuntimeTranscriptMessage[]): SessionSnapshotMessage[] {
    return messages.map((message) => ({
        ...message,
        role: message.role === 'agent' ? 'agent' : 'user',
        visitedStages: message.visitedStages || [],
    }));
}

export interface SessionContextType {
    tasks: Task[];
    sessions: Session[];
    currentTask: Task | null;
    currentSession: Session | null;
    currentTranscript: SessionSnapshotMessage[];
    /** Full run state fetched when SessionProvider loaded the active session from the server, or null on cached switches. */
    initialSessionState?: InitialSessionState | null;
    attachedFiles: string[];
    loadError: string | null;
    retryLoad: () => void;
    createTask: () => Promise<boolean>;
    createSession: (taskId?: string) => Promise<boolean>;
    switchTask: (taskId: string) => void;
    switchSession: (sessionId: string) => void;
    deleteTask: (taskId: string) => void;
    deleteSession: (sessionId: string) => void;
    updateTaskName: (taskId: string, name: string) => void;
    updateSessionName: (sessionId: string, name: string) => void;
    setCurrentTranscript: (sessionId: string, messages: SessionSnapshotMessage[]) => void;
    setAttachedFiles: (files: string[] | ((prev: string[]) => string[]), targetSessionId?: string) => void;
    toggleAttachedFile: (filePath: string) => void;
    clearAttachedFiles: () => void;
    isFileAttached: (filePath: string) => boolean;
    /**
     * The latest run that started or finished in any session, whoever ran it: this view, another
     * window, or a phone through a message channel. The chat view uses it to follow a run it did
     * not start. Null until one is seen.
     */
    runActivity: RunActivity | null;
}

/** A run starting (its first message) or finishing in a session, as the event stream reports it. */
export interface RunActivity {
    readonly sessionId: string;
    readonly phase: 'started' | 'finished';
    /** Increases with each report, so the same session and phase twice still reads as new. */
    readonly seq: number;
}

const SessionContext = createContext<SessionContextType | undefined>(undefined);

function readCurrentTaskId(): string {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(CURRENT_TASK_STORAGE_KEY) || '';
}

function writeCurrentTaskId(taskId: string) {
    if (typeof window === 'undefined') return;
    if (taskId) window.localStorage.setItem(CURRENT_TASK_STORAGE_KEY, taskId);
    else window.localStorage.removeItem(CURRENT_TASK_STORAGE_KEY);
}

function readCurrentSessionId(): string {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(CURRENT_SESSION_STORAGE_KEY) || '';
}

function writeCurrentSessionId(sessionId: string) {
    if (typeof window === 'undefined') return;
    if (sessionId) window.localStorage.setItem(CURRENT_SESSION_STORAGE_KEY, sessionId);
    else window.localStorage.removeItem(CURRENT_SESSION_STORAGE_KEY);
}

export function SessionProvider({
    children,
    transcriptCacheLimit = DEFAULT_TRANSCRIPT_CACHE_LIMIT,
}: {
    children: ReactNode;
    transcriptCacheLimit?: number;
}) {
    const { t } = useLanguage();
    const [isLoaded, setIsLoaded] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [loadAttempt, setLoadAttempt] = useState(0);
    // Only a successful load that found no tasks is a first use; a failed one must not create anything.
    const [foundNoTasks, setFoundNoTasks] = useState(false);
    const [tasks, setTasks] = useState<Task[]>([]);
    const [sessions, setSessions] = useState<Session[]>([]);
    const [currentTaskId, setCurrentTaskId] = useState('');
    const [currentSessionId, setCurrentSessionId] = useState('');
    const [transcriptsBySession, setTranscriptsBySession] = useState<SessionTranscriptStore>(() => new Map());
    const [initialSessionState, setInitialSessionState] = useState<InitialSessionState | null>(null);
    const [attachedFilesBySession, setAttachedFilesBySession] = useState<SessionAttachedFilesStore>({});
    const [runActivity, setRunActivity] = useState<RunActivity | null>(null);
    const titleSaveRequestedRef = useRef<Set<string>>(new Set());
    const sessionNamesRef = useRef<Record<string, string>>({});
    const switchRequestSeqRef = useRef(0);
    const pendingLoadSessionIdRef = useRef<string | null>(null);

    const showErrorToast = useCallback((prefix: string, error: unknown) => {
        const detail = getErrorMessage(error, '');
        const message = detail && detail !== prefix ? `${prefix}: ${detail}` : prefix;
        notify.error(message, { id: 'session-error', duration: Infinity, closeButton: true });
    }, []);

    const retryLoad = useCallback(() => {
        setLoadError(null);
        setIsLoaded(false);
        setLoadAttempt((attempt) => attempt + 1);
    }, []);

    const defaultTaskName = t('task.new') || 'New task';
    const defaultSessionName = t('session.new') || 'New session';

    useEffect(() => {
        sessionNamesRef.current = Object.fromEntries(sessions.map((session) => [session.id, session.name]));
    }, [sessions]);

    const warmSession = useCallback((sessionId: string) => {
        void prepareSessionViaRuntime(sessionId).catch((error) => {
            console.warn('Failed to prepare session runtime:', error);
        });
    }, []);

    const toTask = useCallback((task: { id: string; name: string; createdAt?: number; updatedAt?: number }): Task => ({
        id: task.id,
        name: DEFAULT_TASK_NAMES.has(task.name) ? defaultTaskName : task.name,
        createdAt: new Date(task.createdAt ?? Date.now()).toISOString(),
        updatedAt: new Date(task.updatedAt ?? Date.now()).toISOString(),
    }), [defaultTaskName]);
    const toSession = useCallback((session: { id: string; taskId?: string; name: string; createdAt?: number; updatedAt?: number }): Session => ({
        id: session.id,
        taskId: session.taskId ?? '',
        name: DEFAULT_SESSION_NAMES.has(session.name) ? defaultSessionName : session.name,
        createdAt: new Date(session.createdAt ?? Date.now()).toISOString(),
        ...(session.updatedAt !== undefined ? { updatedAt: new Date(session.updatedAt).toISOString() } : {}),
    }), [defaultSessionName]);

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            try {
                const [runtimeTasks, runtimeSessions] = await Promise.all([
                    listTasksViaRuntime(),
                    listSessionsViaRuntime(),
                ]);
                if (cancelled) return;

                const loadedTasks: Task[] = runtimeTasks.map(toTask);
                const loadedSessions: Session[] = runtimeSessions.map(toSession);

                const storedSessionId = readCurrentSessionId();
                const storedTaskId = readCurrentTaskId();
                const selectedTask = loadedTasks.find((task) => task.id === storedTaskId)
                    || loadedTasks.find((task) => task.id === loadedSessions.find((session) => session.id === storedSessionId)?.taskId)
                    || loadedTasks[0]
                    || null;
                const selectedSession = selectedTask
                    ? loadedSessions.find((session) => session.id === storedSessionId && session.taskId === selectedTask.id)
                        || loadedSessions.find((session) => session.taskId === selectedTask.id)
                        || null
                    : null;

                let transcripts: SessionTranscriptStore = new Map();
                let loadedInitialState: InitialSessionState | null = null;
                const attached: SessionAttachedFilesStore = {};
                if (selectedSession) {
                    const sessionState = await getSessionStateViaRuntime(selectedSession.id);
                    if (cancelled) return;
                    const normalizedMessages = normalizeTranscriptMessages(sessionState.messages);
                    transcripts = setCachedTranscript(
                        new Map(),
                        selectedSession.id,
                        normalizedMessages,
                        selectedSession.id,
                        transcriptCacheLimit,
                    );
                    loadedInitialState = {
                        sessionId: selectedSession.id,
                        state: { ...sessionState, messages: normalizedMessages },
                    };
                    warmSession(selectedSession.id);
                }

                setTasks(loadedTasks);
                setFoundNoTasks(loadedTasks.length === 0);
                setSessions(loadedSessions);
                switchRequestSeqRef.current += 1;
                pendingLoadSessionIdRef.current = null;
                selectionSeqRef.current += 1;
                currentTaskIdRef.current = selectedTask?.id || '';
                currentSessionIdRef.current = selectedSession?.id || '';
                setCurrentTaskId(selectedTask?.id || '');
                setCurrentSessionId(selectedSession?.id || '');
                writeCurrentTaskId(selectedTask?.id || '');
                writeCurrentSessionId(selectedSession?.id || '');
                setTranscriptsBySession(transcripts);
                setInitialSessionState(loadedInitialState);
                setAttachedFilesBySession(attached);
                setLoadError(null);
            } catch (error) {
                console.error('Failed to load tasks:', error);
                if (!cancelled) {
                    setLoadError(getErrorMessage(error, t('session.loadFailed')));
                }
            } finally {
                if (!cancelled) setIsLoaded(true);
            }
        };

        void load();
        return () => {
            cancelled = true;
        };
    }, [loadAttempt, t, toSession, toTask, transcriptCacheLimit, warmSession]);

    /*
     * Conversations also change outside this view: a phone through Feishu or WeChat, or another
     * window. One standing subscription to the user's events keeps the view current: a session it
     * does not list reloads the task and session lists, a finished run drops the cached transcript
     * of a session in the background so opening it reloads, and every run start or finish is
     * reported (runActivity) so the chat view can follow a run in the open session.
     * Only run starts and finishes are read; streamed tokens are left to the chat view.
     */
    const sessionsRef = useRef(sessions);
    sessionsRef.current = sessions;
    const tasksRef = useRef(tasks);
    tasksRef.current = tasks;
    const currentTaskIdRef = useRef(currentTaskId);
    currentTaskIdRef.current = currentTaskId;
    const currentSessionIdRef = useRef(currentSessionId);
    currentSessionIdRef.current = currentSessionId;
    const selectionSeqRef = useRef(0);
    useEffect(() => {
        if (!isLoaded) return;
        let refreshTimer: ReturnType<typeof setTimeout> | undefined;
        let seq = 0;
        const refreshLists = async () => {
            try {
                const [runtimeTasks, runtimeSessions] = await Promise.all([listTasksViaRuntime(), listSessionsViaRuntime()]);
                const known = new Map(sessionsRef.current.map((session) => [session.id, session]));
                setTasks(runtimeTasks.map(toTask));
                setFoundNoTasks(runtimeTasks.length === 0);
                // Sessions already listed keep their local state (name, created time).
                setSessions(runtimeSessions.map((session) => known.get(session.id) ?? toSession(session)));
            } catch (error) {
                console.warn('Failed to refresh tasks and sessions:', error);
            }
        };
        const scheduleRefresh = () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => void refreshLists(), 400);
        };
        const unsubscribe = subscribeRuntimeEvents((raw) => {
            const envelope = raw as { sessionId?: unknown; event?: { type?: unknown } } | null;
            const sessionId = typeof envelope?.sessionId === 'string' ? envelope.sessionId : undefined;
            const type = envelope?.event?.type;
            if (!sessionId || (type !== 'agent.message_started' && type !== 'agent.completed')) return;
            if (!sessionsRef.current.some((session) => session.id === sessionId)) scheduleRefresh();
            if (type === 'agent.completed' && sessionId !== currentSessionIdRef.current) {
                setTranscriptsBySession((prev) => deleteCachedTranscripts(prev, [sessionId]));
            }
            seq += 1;
            setRunActivity({ sessionId, phase: type === 'agent.completed' ? 'finished' : 'started', seq });
        }, undefined, { onResync: scheduleRefresh });
        return () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            unsubscribe();
        };
    }, [isLoaded, toSession, toTask]);

    const currentTask = useMemo(
        () => tasks.find((task) => task.id === currentTaskId) || null,
        [currentTaskId, tasks],
    );
    const currentSession = useMemo(
        () => sessions.find((session) => session.id === currentSessionId && session.taskId === currentTaskId) || null,
        [currentSessionId, currentTaskId, sessions],
    );

    const currentTranscript = useMemo(
        () => currentSession ? transcriptsBySession.get(currentSession.id) || [] : [],
        [currentSession, transcriptsBySession],
    );
    const attachedFiles = useMemo(
        () => currentSession ? attachedFilesBySession[currentSession.id] || [] : [],
        [attachedFilesBySession, currentSession],
    );

    const setSelection = useCallback((taskId: string, sessionId: string): number => {
        switchRequestSeqRef.current += 1;
        pendingLoadSessionIdRef.current = null;
        selectionSeqRef.current += 1;
        currentTaskIdRef.current = taskId;
        currentSessionIdRef.current = sessionId;
        setCurrentTaskId(taskId);
        setCurrentSessionId(sessionId);
        writeCurrentTaskId(taskId);
        writeCurrentSessionId(sessionId);
        return selectionSeqRef.current;
    }, []);

    const selectSession = useCallback((sessionId: string) => {
        const session = sessionsRef.current.find((item) => item.id === sessionId);
        if (!session) return;
        setSelection(session.taskId, session.id);
        warmSession(session.id);
    }, [setSelection, warmSession]);

    /** Opens a new empty session in a task and makes it current, ready for the first message. */
    const openSession = useCallback(async (taskId: string): Promise<boolean> => {
        try {
            const created = await createSessionViaRuntime(taskId, defaultSessionName);
            const session: Session = {
                id: created.id,
                taskId: created.taskId || taskId,
                name: created.name || defaultSessionName,
                createdAt: new Date(created.createdAt ?? Date.now()).toISOString(),
            };
            setSessions((prev) => [session, ...prev.filter((item) => item.id !== session.id)]);
            setTranscriptsBySession((prev) => setCachedTranscript(prev, session.id, [], session.id, transcriptCacheLimit));
            setInitialSessionState(null);
            setAttachedFilesBySession((prev) => ({ ...prev, [session.id]: [] }));
            setSelection(session.taskId, session.id);
            warmSession(session.id);
            return true;
        } catch (error) {
            console.warn('Failed to create session:', error);
            showErrorToast(t('session.createFailed'), error);
            return false;
        }
    }, [defaultSessionName, setSelection, showErrorToast, t, transcriptCacheLimit, warmSession]);

    const createSession = useCallback(async (taskId = currentTask?.id || ''): Promise<boolean> => {
        if (!taskId) return false;
        return openSession(taskId);
    }, [currentTask?.id, openSession]);

    const createTask = useCallback(async (): Promise<boolean> => {
        try {
            const created = await createTaskWithIdViaRuntime(defaultTaskName);
            const now = new Date().toISOString();
            const task: Task = {
                id: created.id,
                name: created.name || defaultTaskName,
                createdAt: now,
                updatedAt: now,
            };
            setTasks((prev) => [task, ...prev.filter((item) => item.id !== task.id)]);
            setSelection(task.id, '');
            // A new task opens straight into a session, so the user can type at once.
            void openSession(task.id);
            return true;
        } catch (error) {
            console.warn('Failed to create task:', error);
            showErrorToast(t('task.createFailed'), error);
            return false;
        }
    }, [defaultTaskName, openSession, setSelection, showErrorToast, t]);

    // First use: there is nothing to pick, so open a task and a session straight away and let the first question be one step.
    const firstTaskCreatedRef = useRef(false);
    useEffect(() => {
        if (!foundNoTasks || firstTaskCreatedRef.current) return;
        firstTaskCreatedRef.current = true;
        void createTask();
    }, [createTask, foundNoTasks]);


    const loadUncachedSession = useCallback((
        sessionId: string,
        options: { selectOnLoad: boolean },
    ) => {
        const requestSeq = ++switchRequestSeqRef.current;
        pendingLoadSessionIdRef.current = sessionId;
        void getSessionStateViaRuntime(sessionId).then((sessionState) => {
            if (switchRequestSeqRef.current !== requestSeq) return;
            pendingLoadSessionIdRef.current = null;
            if (!sessionsRef.current.some((item) => item.id === sessionId)) return;
            const normalizedMessages = normalizeTranscriptMessages(sessionState.messages);
            setTranscriptsBySession((prev) => setCachedTranscript(
                prev,
                sessionId,
                normalizedMessages,
                sessionId,
                transcriptCacheLimit,
            ));
            setInitialSessionState({
                sessionId,
                state: { ...sessionState, messages: normalizedMessages },
            });
            if (options.selectOnLoad) {
                selectSession(sessionId);
            }
        }).catch((error: unknown) => {
            if (switchRequestSeqRef.current !== requestSeq) return;
            pendingLoadSessionIdRef.current = null;
            console.warn('Failed to load session:', error);
            showErrorToast(t('session.switchFailed'), error);
        });
    }, [selectSession, showErrorToast, t, transcriptCacheLimit]);

    const activateAutoSwitchedSession = useCallback((nextSession: Session): number => {
        const expectedSelectionSeq = setSelection(nextSession.taskId, nextSession.id);
        warmSession(nextSession.id);
        if (!transcriptsBySession.has(nextSession.id)) {
            loadUncachedSession(nextSession.id, { selectOnLoad: false });
        } else {
            setTranscriptsBySession((prev) => touchCachedTranscript(prev, nextSession.id, nextSession.id, transcriptCacheLimit));
        }
        return expectedSelectionSeq;
    }, [loadUncachedSession, setSelection, transcriptCacheLimit, transcriptsBySession, warmSession]);

    const switchSession = useCallback((sessionId: string) => {
        if (!sessions.some((session) => session.id === sessionId)) return;
        if (!transcriptsBySession.has(sessionId)) {
            loadUncachedSession(sessionId, { selectOnLoad: true });
            return;
        }
        setTranscriptsBySession((prev) => touchCachedTranscript(prev, sessionId, sessionId, transcriptCacheLimit));
        setInitialSessionState(null);
        selectSession(sessionId);
    }, [loadUncachedSession, selectSession, sessions, transcriptCacheLimit, transcriptsBySession]);

    const switchTask = useCallback((taskId: string) => {
        if (!tasks.some((task) => task.id === taskId)) return;
        const firstSession = sessions.find((session) => session.taskId === taskId);
        if (firstSession) {
            switchSession(firstSession.id);
            return;
        }
        setSelection(taskId, '');
    }, [sessions, setSelection, switchSession, tasks]);

    const deleteSession = useCallback((sessionId: string) => {
        const targetIndex = sessions.findIndex((session) => session.id === sessionId);
        if (targetIndex === -1) return;
        const target = sessions[targetIndex];
        const previousTranscript = transcriptsBySession.get(sessionId);
        const previousAttached = attachedFilesBySession[sessionId];
        const previousTaskId = currentTaskIdRef.current;
        const previousSessionId = currentSessionIdRef.current;
        const wasCurrentSession = sessionId === previousSessionId;

        const nextSessions = sessions.filter((session) => session.id !== sessionId);
        if (pendingLoadSessionIdRef.current === sessionId) {
            switchRequestSeqRef.current += 1;
            pendingLoadSessionIdRef.current = null;
        }
        setSessions((prev) => prev.filter((session) => session.id !== sessionId));
        setTranscriptsBySession((prev) => deleteCachedTranscripts(prev, [sessionId]));
        setAttachedFilesBySession((prev) => {
            if (prev[sessionId] === undefined) return prev;
            const next = { ...prev };
            delete next[sessionId];
            return next;
        });
        let expectedSelectionSeq: number | null = null;
        if (wasCurrentSession) {
            const next = nextSessions.find((session) => session.taskId === target.taskId);
            setInitialSessionState(null);
            if (next) {
                expectedSelectionSeq = activateAutoSwitchedSession(next);
            } else {
                expectedSelectionSeq = setSelection(previousTaskId, '');
            }
        }
        void deleteSessionViaRuntime(sessionId).catch((error: unknown) => {
            console.warn('Failed to delete session:', error);
            setSessions((prev) => {
                if (prev.some((session) => session.id === target.id)) return prev;
                const next = [...prev];
                next.splice(Math.min(targetIndex, next.length), 0, target);
                return next;
            });
            if (previousTranscript !== undefined) {
                setTranscriptsBySession((prev) => (
                    prev.has(sessionId)
                        ? prev
                        : setCachedTranscript(prev, sessionId, previousTranscript, currentSessionIdRef.current, transcriptCacheLimit)
                ));
            }
            if (previousAttached !== undefined) {
                setAttachedFilesBySession((prev) => (
                    prev[sessionId] === undefined ? { ...prev, [sessionId]: previousAttached } : prev
                ));
            }
            if (
                wasCurrentSession
                && expectedSelectionSeq !== null
                && selectionSeqRef.current === expectedSelectionSeq
            ) {
                setSelection(previousTaskId, previousSessionId);
            }
            showErrorToast(t('session.deleteFailed'), error);
        });
    }, [activateAutoSwitchedSession, attachedFilesBySession, sessions, setSelection, showErrorToast, t, transcriptCacheLimit, transcriptsBySession]);

    const deleteTask = useCallback((taskId: string) => {
        const targetTaskIndex = tasks.findIndex((task) => task.id === taskId);
        if (targetTaskIndex === -1) return;
        const removedTask = tasks[targetTaskIndex];
        const removedSessions: Array<{ session: Session; index: number }> = [];
        const removedSessionIds = new Set<string>();
        sessions.forEach((session, index) => {
            if (session.taskId === taskId) {
                removedSessions.push({ session, index });
                removedSessionIds.add(session.id);
            }
        });
        const removedTranscripts: Array<[string, SessionSnapshotMessage[]]> = [];
        const removedAttached: Array<[string, string[]]> = [];
        for (const id of removedSessionIds) {
            const cached = transcriptsBySession.get(id);
            if (cached !== undefined) {
                removedTranscripts.push([id, cached]);
            }
            if (attachedFilesBySession[id] !== undefined) {
                removedAttached.push([id, attachedFilesBySession[id]]);
            }
        }
        const previousTaskId = currentTaskIdRef.current;
        const previousSessionId = currentSessionIdRef.current;
        const wasCurrentTask = taskId === previousTaskId;

        const nextTasks = tasks.filter((task) => task.id !== taskId);
        const nextSessions = sessions.filter((session) => session.taskId !== taskId);
        if (pendingLoadSessionIdRef.current && removedSessionIds.has(pendingLoadSessionIdRef.current)) {
            switchRequestSeqRef.current += 1;
            pendingLoadSessionIdRef.current = null;
        }
        setTasks((prev) => prev.filter((task) => task.id !== taskId));
        setSessions((prev) => prev.filter((session) => session.taskId !== taskId));
        setTranscriptsBySession((prev) => deleteCachedTranscripts(prev, removedSessionIds));
        setAttachedFilesBySession((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const id of removedSessionIds) {
                if (id in next) {
                    delete next[id];
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
        let expectedSelectionSeq: number | null = null;
        if (wasCurrentTask) {
            setInitialSessionState(null);
            const nextTask = nextTasks[0] || null;
            const nextSession = nextTask ? nextSessions.find((session) => session.taskId === nextTask.id) || null : null;
            if (nextSession) {
                expectedSelectionSeq = activateAutoSwitchedSession(nextSession);
            } else {
                expectedSelectionSeq = setSelection(nextTask?.id || '', '');
            }
        }
        void deleteTaskViaRuntime(taskId).catch((error: unknown) => {
            console.warn('Failed to delete task:', error);
            setTasks((prev) => {
                if (prev.some((task) => task.id === removedTask.id)) return prev;
                const next = [...prev];
                next.splice(Math.min(targetTaskIndex, next.length), 0, removedTask);
                return next;
            });
            if (removedSessions.length > 0) {
                setSessions((prev) => {
                    const next = [...prev];
                    for (const { session, index } of removedSessions) {
                        if (!next.some((item) => item.id === session.id)) {
                            next.splice(Math.min(index, next.length), 0, session);
                        }
                    }
                    return next;
                });
            }
            if (removedTranscripts.length > 0) {
                setTranscriptsBySession((prev) => {
                    let next = prev;
                    for (const [id, messages] of removedTranscripts) {
                        if (!next.has(id)) {
                            next = setCachedTranscript(next, id, messages, currentSessionIdRef.current, transcriptCacheLimit);
                        }
                    }
                    return next;
                });
            }
            if (removedAttached.length > 0) {
                setAttachedFilesBySession((prev) => {
                    const next = { ...prev };
                    for (const [id, files] of removedAttached) {
                        if (next[id] === undefined) next[id] = files;
                    }
                    return next;
                });
            }
            if (
                wasCurrentTask
                && expectedSelectionSeq !== null
                && selectionSeqRef.current === expectedSelectionSeq
            ) {
                setSelection(previousTaskId, previousSessionId);
            }
            showErrorToast(t('task.deleteFailed'), error);
        });
    }, [activateAutoSwitchedSession, attachedFilesBySession, sessions, setSelection, showErrorToast, t, tasks, transcriptCacheLimit, transcriptsBySession]);

    const updateTaskName = useCallback((taskId: string, name: string) => {
        const previousName = tasksRef.current.find((task) => task.id === taskId)?.name;
        const nextName = name.trim() || defaultTaskName;
        setTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, name: nextName } : task));
        void renameTaskViaRuntime(taskId, nextName).catch((error: unknown) => {
            console.warn('Failed to rename task:', error);
            if (previousName !== undefined) {
                setTasks((prev) => prev.map((task) => task.id === taskId ? { ...task, name: previousName } : task));
            }
            showErrorToast(t('task.renameFailed'), error);
        });
    }, [defaultTaskName, showErrorToast, t]);

    const updateSessionName = useCallback((sessionId: string, name: string) => {
        const previousName = sessionNamesRef.current[sessionId] ?? sessionsRef.current.find((session) => session.id === sessionId)?.name;
        const nextName = name.trim() || defaultSessionName;
        sessionNamesRef.current[sessionId] = nextName;
        setSessions((prev) => prev.map((session) => session.id === sessionId ? { ...session, name: nextName } : session));
        void renameSessionViaRuntime(sessionId, nextName).catch((error: unknown) => {
            console.warn('Failed to rename session:', error);
            if (previousName !== undefined) {
                sessionNamesRef.current[sessionId] = previousName;
                setSessions((prev) => prev.map((session) => session.id === sessionId ? { ...session, name: previousName } : session));
            }
            showErrorToast(t('session.renameFailed'), error);
        });
    }, [defaultSessionName, showErrorToast, t]);

    const setCurrentTranscript = useCallback((sessionId: string, messages: SessionSnapshotMessage[]) => {
        setTranscriptsBySession((prev) => setCachedTranscript(
            prev,
            sessionId,
            messages,
            currentSessionIdRef.current,
            transcriptCacheLimit,
        ));
        const sessionName = sessionNamesRef.current[sessionId];
        const isUntitled = DEFAULT_SESSION_NAMES.has(sessionName);
        const firstUserMessage = messages.find((message) => message.role === 'user');
        const title = firstUserMessage ? cleanSessionTitle(firstUserMessage.content) : '';
        const shouldSaveTitleNow = Boolean(isUntitled && title && !titleSaveRequestedRef.current.has(sessionId));
        if (shouldSaveTitleNow) {
            titleSaveRequestedRef.current.add(sessionId);
            // Naming is best-effort: a failed rename must never interrupt the answer.
            sessionNamesRef.current[sessionId] = title;
            setSessions((prev) => prev.map((session) => (
                session.id === sessionId ? { ...session, name: title } : session
            )));
            void renameSessionViaRuntime(sessionId, title).catch((error) => {
                console.warn('Failed to rename session:', error);
            });
            const currentSess = sessionsRef.current.find((session) => session.id === sessionId);
            const parentTask = currentSess ? tasksRef.current.find((task) => task.id === currentSess.taskId) : undefined;
            const siblingCount = currentSess ? sessionsRef.current.filter((session) => session.taskId === currentSess.taskId).length : 0;
            if (parentTask && (DEFAULT_TASK_NAMES.has(parentTask.name) || parentTask.name === defaultTaskName) && siblingCount <= 1) {
                updateTaskName(parentTask.id, title);
            }
        }
    }, [defaultTaskName, transcriptCacheLimit, updateTaskName]);

    const setAttachedFiles = useCallback((
        files: string[] | ((prev: string[]) => string[]),
        targetSessionId?: string,
    ) => {
        const resolvedSessionId = targetSessionId ?? currentSession?.id;
        if (!resolvedSessionId) return;
        setAttachedFilesBySession((prev) => {
            const current = prev[resolvedSessionId] || [];
            const nextFiles = typeof files === 'function' ? files(current) : files;
            const deduped = Array.from(new Set(nextFiles));
            if (deduped.length === current.length && deduped.every((item, index) => item === current[index])) {
                return prev;
            }
            return { ...prev, [resolvedSessionId]: deduped };
        });
    }, [currentSession?.id]);

    const toggleAttachedFile = useCallback((filePath: string) => {
        if (!currentSession) return;
        const sessionId = currentSession.id;
        setAttachedFilesBySession((prev) => {
            const current = prev[sessionId] || [];
            const next = current.includes(filePath) ? current.filter((item) => item !== filePath) : [...current, filePath];
            return { ...prev, [sessionId]: next };
        });
    }, [currentSession]);

    const clearAttachedFiles = useCallback(() => {
        if (!currentSession) return;
        setAttachedFilesBySession((prev) => ({ ...prev, [currentSession.id]: [] }));
    }, [currentSession]);

    const isFileAttached = useCallback((filePath: string) => attachedFiles.includes(filePath), [attachedFiles]);

    const contextValue = useMemo<SessionContextType>(() => ({
        initialSessionState,
        tasks,
        sessions,
        currentTask,
        currentSession,
        currentTranscript,
        attachedFiles,
        loadError,
        retryLoad,
        createTask,
        createSession,
        switchTask,
        switchSession,
        deleteTask,
        deleteSession,
        updateTaskName,
        updateSessionName,
        setCurrentTranscript,
        setAttachedFiles,
        toggleAttachedFile,
        clearAttachedFiles,
        isFileAttached,
        runActivity,
    }), [
        initialSessionState,
        tasks,
        sessions,
        currentTask,
        currentSession,
        currentTranscript,
        attachedFiles,
        loadError,
        retryLoad,
        createTask,
        createSession,
        switchTask,
        switchSession,
        deleteTask,
        deleteSession,
        updateTaskName,
        updateSessionName,
        setCurrentTranscript,
        setAttachedFiles,
        toggleAttachedFile,
        clearAttachedFiles,
        isFileAttached,
        runActivity,
    ]);

    if (!isLoaded) return null;

    return (
        <SessionContext.Provider value={contextValue}>
            {children}
        </SessionContext.Provider>
    );
}

export function useSession() {
    const context = useContext(SessionContext);
    if (!context) throw new Error('useSession must be used within a SessionProvider');
    return context;
}
