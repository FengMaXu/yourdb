import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AGENT_ROW, MESSAGE_COLUMN, USER_ROW } from './chat-styles';
import {
    ArrowDown,
    Folder,
    Send,
    Plus,
    Upload,
    X,
    ChevronRight,
    Database,
} from 'lucide-react';
import { FileIcon } from './FileIcons';
import {
    uploadWorkspaceFile,
    type SSEEvent,
    type WidgetSpec,
    type SessionSnapshotMessage,
    type AgentProgressStage,
    type AgentTerminalReason,
} from '../api/client';
import { answerClarificationViaRuntime, getSessionRunStateViaRuntime, getSessionStateViaRuntime, getTranscriptViaRuntime, steerAgentViaRuntime, stopAgentViaRuntime, type RuntimeResyncReason, type RuntimeSessionState } from '../api/runtime-client';
import { attachRunViaRuntime, sendChatViaRuntime, type ChatStreamOptions, type RuntimeChatHandle } from '../api/chat-events';
import { isModelNotConfiguredError } from './ModelSetupPrompt';
import { getErrorMessage } from '../utils/errors';
import type { ToolData, ToolPanelFocusTarget } from './ToolPanel';
import { asRecord, extractQueryRowCount, specPathLabel } from './tool-audit';
import { useSession, type Session, type Task } from '../hooks/useSession';
import { formatTemplate, translate, useLanguage, type Language } from '../context/LanguageContext';
import { useOptionalPreview } from '../context/PreviewContext';
import AgentOrbitIcon from './AgentOrbitIcon';
import { IdCard } from 'lucide-react';
import { isAgentMessageEmpty } from '../utils/agent-message';
import { formatMessageTime, groupIntoTurns, type ChatItem } from '../utils/agent-turns';
import AgentTurn from './AgentTurn';
import ChatComposer, { sendButton, type ChatComposerHandle } from './ChatComposer';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { SampleDatabaseIntro } from './SampleDatabaseIntro';
import { SetupChecklist } from './SetupChecklist';
import { useReadiness } from '../hooks/useReadiness';
import { mergeToolResultState, type ToolCallState } from './tool-event-state';
import { chatRunReducer, initialChatRunState, isRunActive, runConnection, runReason as selectRunReason, type ChatRunReason } from './chat-run-state';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface SkillActivation {
    name: string;
    description?: string;
    when_to_use?: string;
    location?: string;
    source_scope?: string;
    granted_permissions?: string[];
    model_override?: string | null;
    ui_message?: string;
    source?: string;
    command_text?: string;
    skill_dir?: string;
}

interface AgentMessage {
    id: string;
    role: 'agent';
    content: string;
    transientContent: string;
    reasoningContent: string;
    messageId: string;
    toolCallsById: Record<string, ToolCallState>;
    widgetsById: Record<string, WidgetSpec>;
    skillActivations: SkillActivation[];
    currentStage: AgentProgressStage;
    visitedStages: AgentProgressStage[];
    terminalReason: AgentTerminalReason;
    retryNotice?: string;
    statusNotice?: string;
    timestamp?: number;
}

interface UserMessage {
    id: string;
    role: 'user';
    content: string;
    attachments?: string[];
    timestamp?: number;
}

type ChatMessage = AgentMessage | UserMessage;

interface ChatAreaProps {
    onUpdateTools?: (tools: ToolData[]) => void;
    onOpenToolPanel?: (target?: Omit<ToolPanelFocusTarget, 'seq'>) => void;
    onToggleToolPanel?: () => void;
    toolPanelToggleRef?: React.Ref<HTMLButtonElement>;
    isToolPanelOpen?: boolean;
    onToggleFilesDrawer?: () => void;
    filesDrawerToggleRef?: React.Ref<HTMLButtonElement>;
    isFilesDrawerOpen?: boolean;
    hasTools?: boolean;
    /** Called when the runtime refuses a turn because no model is configured. */
    onModelNotConfigured?: () => void;
    /** Opens the inline guided setup drawer from the empty-session checklist. */
    onStartSetup?: (step: 'model' | 'database') => void;
}

/** Starter questions an empty session offers; a click puts one in the input to edit before sending. */
const STARTER_PROMPTS = ['query', 'trend', 'dashboard', 'report'] as const;
/** How long after this view saw its own run end a run-finished report is taken to be that run's. */
const FOLLOWED_RUN_END_WINDOW_MS = 10_000;
/** Maximum accepted length for a single drill-down or navigate-back preview message field. */
const MAX_PREVIEW_FIELD_LENGTH = 500;

function readPreviewField(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_PREVIEW_FIELD_LENGTH) return null;
    return trimmed;
}

const STAGE_ORDER: AgentProgressStage[] = [
    'sent',
    'understanding',
    'selecting_tool',
    'executing_query',
    'generating_answer',
];

const stageIndex = (stage: AgentProgressStage) => STAGE_ORDER.indexOf(stage);

const advanceStage = (message: AgentMessage, stage: AgentProgressStage): AgentMessage => {
    if (stageIndex(stage) <= stageIndex(message.currentStage)) {
        return message;
    }
    const visitedStages = STAGE_ORDER.filter((item) => stageIndex(item) <= stageIndex(stage));
    return {
        ...message,
        currentStage: stage,
        visitedStages,
    };
};

/** A resync reads the session state up to this many times, waiting 1, 2, 4… s between tries. */
const RESYNC_ATTEMPTS = 4;
const RESYNC_RETRY_MS = 1_000;

const setTerminalReason = (message: AgentMessage, reason: AgentTerminalReason): AgentMessage => ({
    ...message,
    terminalReason: reason,
});

const createLocalAgentMessage = (messageId: string): AgentMessage => ({
    id: `local-${messageId}`,
    role: 'agent',
    timestamp: Date.now(),
    content: '',
    transientContent: '',
    reasoningContent: '',
    messageId,
    toolCallsById: {},
    widgetsById: {},
    skillActivations: [],
    currentStage: 'sent',
    visitedStages: ['sent'],
    terminalReason: null,
});

const toSnapshotMessage = (message: ChatMessage): SessionSnapshotMessage => {
    if (message.role === 'user') {
        return {
            id: message.id,
            role: 'user',
            content: message.content,
            ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        };
    }

    return {
        id: message.id,
        role: 'agent',
        content: message.content,
        reasoningContent: message.reasoningContent,
        messageId: message.messageId,
        toolCallsById: message.toolCallsById,
        widgetsById: message.widgetsById,
        skillActivations: message.skillActivations,
        currentStage: message.currentStage,
        visitedStages: message.visitedStages,
        terminalReason: message.terminalReason,
    };
};

const fromSnapshotMessage = (message: SessionSnapshotMessage): ChatMessage => {
    const { timestamp } = message as { timestamp?: unknown };
    const stamp = typeof timestamp === 'number' && Number.isFinite(timestamp) ? { timestamp } : {};
    if (message.role === 'user') {
        return {
            ...stamp,
            id: message.id,
            role: 'user',
            content: message.content,
            ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        };
    }

    return {
        ...stamp,
        id: message.id,
        role: 'agent',
        content: message.content,
        transientContent: '',
        reasoningContent: message.reasoningContent || '',
        messageId: message.messageId || message.id,
        toolCallsById: message.toolCallsById || {},
        widgetsById: message.widgetsById || {},
        skillActivations: (message.skillActivations || []) as SkillActivation[],
        currentStage: message.currentStage || 'sent',
        visitedStages: message.visitedStages?.length ? message.visitedStages : ['sent'],
        terminalReason: message.terminalReason ?? null,
    };
};

type RunStreamStarter = (
    onEvent: (event: SSEEvent) => void,
    onError: (err: unknown) => void,
    onFinish: () => void,
    sessionId: string,
    stream: ChatStreamOptions,
) => RuntimeChatHandle;

const dedupeSkillActivations = (skills: SkillActivation[]) => {
    const seen = new Set<string>();
    return skills.filter((skill) => {
        const key = [skill.name, skill.source, skill.command_text, skill.location].join('|');
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
};

const formatBusinessToolLabel = (tool: ToolCallState, language: Language): string | null => {
    if (tool.status === 'error' || tool.isError) return null;
    const isEn = language === 'en';
    const tr = (key: string) => translate(language, key);
    const colon = tr('common.colon');
    const args = asRecord(tool.arguments);
    const details = asRecord(tool.details);
    const done = tool.status === 'done';

    if (tool.name === 'search_knowledge') {
        const query = typeof args?.query === 'string' ? args.query.trim() : '';
        return `${tr(done ? 'chat.tool.searchKnowledge.done' : 'chat.tool.searchKnowledge.running')}${query ? `${colon}${query}` : ''}`;
    }
    if (tool.name === 'read_knowledge') {
        const path = typeof args?.path === 'string' ? args.path.trim() : '';
        return `${tr(done ? 'chat.tool.readKnowledge.done' : 'chat.tool.readKnowledge.running')}${path ? `${colon}${path}` : ''}`;
    }
    if (tool.name === 'subagent') {
        const tasks = Array.isArray(args?.tasks) ? args.tasks : [];
        const keys = tasks.map((item: any) => item?.key).filter((k: unknown): k is string => typeof k === 'string' && k.trim().length > 0);
        const reviewerOnly = tasks.length > 0 && tasks.every((item: any) => item?.role === 'reviewer');
        const keySuffix = keys.length > 0 ? tr('chat.tool.parens').replace('{content}', () => keys.join(tr('chat.tool.listSep'))) : '';
        const key = reviewerOnly
            ? (done ? 'chat.tool.subagent.review.done' : 'chat.tool.subagent.review.running')
            : (done ? 'chat.tool.subagent.collect.done' : 'chat.tool.subagent.collect.running');
        return `${tr(key)}${keySuffix}`;
    }
    if (tool.name === 'set_answer_spec') {
        const fieldsArgs = asRecord(args?.fields);
        const argPaths = fieldsArgs ? Object.keys(fieldsArgs) : [];
        if (!done) {
            const countSuffix = argPaths.length > 0 ? tr('chat.tool.spec.settingCount').replace('{count}', String(argPaths.length)) : '';
            return `${tr('chat.tool.spec.setting')}${countSuffix}`;
        }
        const openCount = Array.isArray(details?.open) ? details.open.length : 0;
        const undeclaredCount = Array.isArray(details?.undeclared) ? details.undeclared.length : 0;
        if (openCount > 0) {
            return tr('chat.tool.spec.open').replace('{count}', String(openCount));
        }
        if (undeclaredCount > 0) {
            return tr('chat.tool.spec.base').replace('{count}', String(undeclaredCount));
        }
        const revisionFields = Array.isArray(details?.fields) ? details.fields : [];
        if (argPaths.length === 1) {
            const pathLabel = specPathLabel(argPaths[0], isEn);
            return tr('chat.tool.spec.confirmed').replace('{label}', pathLabel);
        }
        const activeCount = revisionFields.filter((f: any) => f?.status && f.status !== 'not_applicable').length;
        if (activeCount > 0) {
            return tr('chat.tool.spec.locked').replace('{count}', String(activeCount));
        }
        return tr('chat.tool.spec.set').replace('{count}', String(argPaths.length));
    }
    if (tool.name === 'begin_query_task') {
        return tr(done ? 'chat.tool.beginQuery.done' : 'chat.tool.beginQuery.running');
    }
    if (tool.name === 'query_database') {
        const rowInfo = extractQueryRowCount(tool);
        const rows = rowInfo?.count;
        const probe = asRecord(args?.probe);
        const countLabel = rows !== undefined
            ? tr('chat.tool.query.rows').replace('{rows}', `${rows}${rowInfo?.truncated ? '+' : ''}`)
            : '';
        if (probe && typeof probe.path === 'string') {
            const label = specPathLabel(probe.path, isEn);
            return formatTemplate(tr(done ? 'chat.tool.query.probe.done' : 'chat.tool.query.probe.running'), {
                label,
                count: countLabel,
            });
        }
        if (args?.kind === 'exploration') {
            return tr(done ? 'chat.tool.query.explore.done' : 'chat.tool.query.explore.running').replace('{count}', countLabel);
        }
        return tr(done ? 'chat.tool.query.exec.done' : 'chat.tool.query.exec.running').replace('{count}', countLabel);
    }
    if (tool.name === 'publish_query_result' || tool.name === 'export_query') {
        const isCsv = tool.name === 'export_query' || details?.format === 'csv' || args?.format === 'csv';
        const hasDisclosure = Boolean(details?.disclosure) || Boolean(tool.result?.includes('[DISCLOSURE]'));
        const rowCount = asRecord(details?.physicalProfile)?.rowCount;
        const rowsText = typeof rowCount === 'number'
            ? tr('chat.tool.query.rows').replace('{rows}', String(rowCount))
            : '';
        if (isCsv) {
            return tr(done ? 'chat.tool.publish.csv.done' : 'chat.tool.publish.csv.running').replace('{rows}', rowsText);
        }
        return tr(done ? 'chat.tool.publish.result.done' : 'chat.tool.publish.result.running')
            .replace('{disclosure}', hasDisclosure ? tr('chat.tool.publish.withDisclosure') : '');
    }
    if (tool.name === 'inspect_answer') {
        return tr(done ? 'chat.tool.inspect.done' : 'chat.tool.inspect.running');
    }
    if (tool.name === 'ask_user_clarification') {
        return tr(done ? 'chat.tool.clarify.done' : 'chat.tool.clarify.running');
    }
    if (tool.name === 'list_tables' || tool.name === 'describe_schema') {
        return tr(done ? 'chat.tool.schema.done' : 'chat.tool.schema.running');
    }
    if (tool.name === 'show_widget') {
        const widget = asRecord(details?.widget);
        const kind = (typeof widget?.kind === 'string' ? widget.kind : typeof args?.kind === 'string' ? args.kind : typeof args?.type === 'string' ? args.type : '').toLowerCase();
        const title = typeof widget?.title === 'string' ? widget.title.trim() : typeof args?.title === 'string' ? args.title.trim() : '';
        const kindLabel = isEn
            ? (kind || tr('chat.tool.widget.default'))
            : kind === 'metric_cards' || kind === 'kpi'
                ? tr('chat.tool.widget.metricCards')
                : kind === 'table'
                    ? tr('chat.tool.widget.table')
                    : kind === 'chart'
                        ? tr('chat.tool.widget.chart')
                        : kind === 'file_link'
                            ? tr('chat.tool.widget.fileLink')
                            : tr('chat.tool.widget.default');
        return formatTemplate(tr(done ? 'chat.tool.widget.done' : 'chat.tool.widget.running'), {
            kind: kindLabel,
            title: title ? `${colon}${title}` : '',
        });
    }
    return null;
};

export const getToolHintLabel = (tool: ToolCallState, t: (key: string) => string, language: Language = 'zh') => {
    if (tool.progressText) {
        return tool.progressText;
    }
    if (tool.name === 'load_skill' && tool.status === 'done' && tool.isError !== true) {
        const details = tool.details && typeof tool.details === 'object' && !Array.isArray(tool.details)
            ? tool.details as { nativeSkill?: unknown }
            : undefined;
        if (typeof details?.nativeSkill === 'string' && details.nativeSkill.trim()) {
            const nativeSkill = details.nativeSkill;
            return t('chat.skillLoaded').replace('{name}', () => nativeSkill);
        }
    }
    const businessLabel = formatBusinessToolLabel(tool, language);
    if (businessLabel) {
        return businessLabel;
    }
    const key = tool.status === 'done' ? 'chat.toolCompleted' : tool.status === 'error' ? 'chat.toolFailed' : 'chat.toolCalling';
    return t(key).replace('{name}', () => tool.name);
};

const getSkillHintLabel = (skill: SkillActivation, t: (key: string) => string) => t('chat.skillActivated').replace('{name}', () => skill.name);

function areToolListsEqual(prev: ToolData[], next: ToolData[]): boolean {
    if (prev.length !== next.length) return false;
    for (let i = 0; i < prev.length; i += 1) {
        const a = prev[i];
        const b = next[i];
        if (
            a.toolCallId !== b.toolCallId
            || a.messageId !== b.messageId
            || a.turnKey !== b.turnKey
            || a.name !== b.name
            || a.args !== b.args
            || a.result !== b.result
            || a.details !== b.details
            || a.status !== b.status
            || a.widgetId !== b.widgetId
            || a.widget !== b.widget
        ) {
            return false;
        }
    }
    return true;
}


interface ActiveChatAreaProps extends ChatAreaProps {
    activeTask: Task;
    activeSession: Session;
    initialSessionState?: RuntimeSessionState | null;
}

const ActiveChatArea: React.FC<ActiveChatAreaProps> = ({
    activeTask: currentTask,
    activeSession: currentSession,
    initialSessionState = null,
    onUpdateTools,
    onOpenToolPanel,
    onToggleToolPanel,
    toolPanelToggleRef,
    isToolPanelOpen = false,
    onToggleFilesDrawer,
    filesDrawerToggleRef,
    isFilesDrawerOpen = false,
    hasTools = false,
    onModelNotConfigured,
    onStartSetup,
}) => {
    const {
        currentTranscript,
        attachedFiles,
        setAttachedFiles,
        clearAttachedFiles,
        setCurrentTranscript,
        runActivity,
    } = useSession();

    const { t, language } = useLanguage();
    const preview = useOptionalPreview();
    const subscribePreviewMessage = preview?.subscribePreviewMessage;
    // Until a model and a database are both set up, the empty page walks the user through them first.
    const readiness = useReadiness();
    const { ready: setupDone, usingSample } = readiness;
    const activeDatabaseLabel = readiness.database === 'ready'
        ? (usingSample ? t('chat.sampleDatabaseBadge') : readiness.databaseLabel)
        : undefined;

    const [messages, setMessages] = useState<ChatMessage[]>(() => currentTranscript.map(fromSnapshotMessage));
    const [runState, dispatchRun] = useReducer(chatRunReducer, initialChatRunState);
    const isStreaming = isRunActive(runState);
    const streamConnection = runConnection(runState);
    // interrupted: the run ended with a server that went away; nothing reported how.
    // rejected: the server refused to stream the session's events (signed out, no access).
    const runReason = selectRunReason(runState);
    const pendingClarification = runState.clarification?.request ?? null;
    const isSubmittingClarification = runState.clarification?.submitting ?? false;
    const [isUploading, setIsUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [clarificationError, setClarificationError] = useState<string | null>(null);
    const [shouldAutoScroll, setShouldAutoScroll] = useState(true);
    const [clarificationInput, setClarificationInput] = useState('');
    const [selectedClarificationOption, setSelectedClarificationOption] = useState<string | null>(null);
    const [isDraggingOver, setIsDraggingOver] = useState(false);

    const dragDepthRef = useRef(0);

    const currentSessionIdRef = useRef(currentSession.id);
    const activeAgentMessageIdRef = useRef<string | null>(null);
    const pendingAgentMessageIdRef = useRef<string | null>(null);
    const agentBufferRef = useRef<Record<string, AgentMessage>>({});
    const onUpdateToolsRef = useRef(onUpdateTools);
    const setCurrentTranscriptRef = useRef(setCurrentTranscript);
    const tRef = useRef(t);
    const messagesRef = useRef<ChatMessage[]>(messages);
    messagesRef.current = messages;
    const dirtyTranscriptRef = useRef(false);
    const lastSyncedMessagesRef = useRef<ChatMessage[]>(messages);
    const lastPublishedToolsRef = useRef<ToolData[]>([]);
    const prevTurnsByKeyRef = useRef<Map<string, Extract<ChatItem<UserMessage, AgentMessage>, { kind: 'turn' }>>>(new Map());
    const retryHandlersRef = useRef<Map<string, { userMessage: UserMessage; handler: () => void }>>(new Map());
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const chatContainerRef = useRef<HTMLDivElement>(null);
    const composerRef = useRef<ChatComposerHandle>(null);
    const clarificationInputRef = useRef<HTMLTextAreaElement>(null);
    const streamHandleRef = useRef<RuntimeChatHandle | null>(null);
    const isRestoringRef = useRef(false);
    const prevSetupDoneRef = useRef(setupDone);
    const initialSessionStateRef = useRef<RuntimeSessionState | null>(initialSessionState);
    initialSessionStateRef.current = initialSessionState;
    const appliedInitialStateRef = useRef<RuntimeSessionState | null>(null);
    const applyServerSessionStateRef = useRef<(sessionId: string, state: RuntimeSessionState, replaceMessages: boolean) => void>(() => undefined);

    // Focus the composer as soon as onboarding finishes and unlocks the chat input.
    useEffect(() => {
        if (!prevSetupDoneRef.current && setupDone) {
            composerRef.current?.focus();
        }
        prevSetupDoneRef.current = setupDone;
    }, [setupDone]);

    useEffect(() => {
        onUpdateToolsRef.current = onUpdateTools;
    }, [onUpdateTools]);

    useEffect(() => {
        setCurrentTranscriptRef.current = setCurrentTranscript;
    }, [setCurrentTranscript]);

    useEffect(() => {
        tRef.current = t;
    }, [t]);

    /** Replace the rendered conversation with a server snapshot and rebuild the live buffers from it. */
    const replaceWithSnapshot = useCallback((snapshot: SessionSnapshotMessage[]) => {
        const restoredMessages = snapshot.map(fromSnapshotMessage);
        setMessages(restoredMessages);
        activeAgentMessageIdRef.current = null;
        pendingAgentMessageIdRef.current = null;
        agentBufferRef.current = {};
        restoredMessages.forEach((message) => {
            if (message.role === 'agent') {
                agentBufferRef.current[message.messageId] = {
                    ...message,
                    toolCallsById: { ...message.toolCallsById },
                    widgetsById: { ...message.widgetsById },
                    skillActivations: [...message.skillActivations],
                    visitedStages: [...message.visitedStages],
                };
            }
        });
    }, []);

    /**
     * Live events were lost (the stream fell behind the server's buffer). Reload
     * what the server has committed; the message still streaming is only
     * complete once committed, so the caller reloads again when the run ends.
     */
    const resyncFromServer = useCallback(async (sessionId: string) => {
        try {
            const snapshot = await getTranscriptViaRuntime(sessionId);
            if (currentSessionIdRef.current === sessionId) {
                replaceWithSnapshot(snapshot);
                dirtyTranscriptRef.current = false;
                setCurrentTranscriptRef.current(sessionId, snapshot);
            }
        } catch (error) {
            console.error('Failed to resynchronize the session transcript', error);
        }
    }, [replaceWithSnapshot]);

    /** The last run this view followed to its end, so its run-finished report is not mistaken for another device's. */
    const followedRunEndRef = useRef<{ sessionId: string; at: number } | null>(null);

    /**
     * Applies a full session snapshot/run state from the server: shows any pending clarification
     * and, when a run is in progress, attaches to its event stream.
     */
    const applyServerSessionState = (sessionId: string, state: RuntimeSessionState, replaceMessages: boolean) => {
        const clarification = state.pendingClarification ? {
            clarification_id: state.pendingClarification.clarificationId,
            question: state.pendingClarification.question,
            options: state.pendingClarification.options,
        } : undefined;
        if (replaceMessages) {
            replaceWithSnapshot(state.messages);
            dirtyTranscriptRef.current = false;
            setCurrentTranscriptRef.current(sessionId, state.messages);
        }
        if (!state.inProgressRun) {
            if (clarification) dispatchRun({ type: 'clarification_requested', request: clarification });
            return;
        }
        const runId = state.inProgressRun.runId;
        dispatchRun({ type: 'run_started' });
        if (clarification) dispatchRun({ type: 'clarification_requested', request: clarification });
        followRun(sessionId, (onEvent, onError, onFinish, streamSessionId, stream) => (
            attachRunViaRuntime(runId, { sequence: state.eventSequence, ...(state.eventInstance ? { instance: state.eventInstance } : {}) }, onEvent, onError, onFinish, streamSessionId, stream)
        ), true);
    };

    /**
     * Checks the session's lightweight run state on the server and, only when a run is in progress,
     * fetches the full transcript snapshot and follows the rest live; a pending clarification is
     * shown either way. Nothing happens once `superseded` says the view moved on or a stream is
     * already followed.
     */
    applyServerSessionStateRef.current = applyServerSessionState;

    const resumeServerRun = (sessionId: string, superseded: () => boolean) => {
        void getSessionRunStateViaRuntime(sessionId).then(async (runState) => {
            if (superseded() || currentSessionIdRef.current !== sessionId || streamHandleRef.current) return;
            if (!runState.inProgressRun) {
                if (runState.pendingClarification) {
                    dispatchRun({
                        type: 'clarification_requested',
                        request: {
                            clarification_id: runState.pendingClarification.clarificationId,
                            question: runState.pendingClarification.question,
                            options: runState.pendingClarification.options,
                        },
                    });
                }
                return;
            }
            const fullState = await getSessionStateViaRuntime(sessionId);
            if (superseded() || currentSessionIdRef.current !== sessionId || streamHandleRef.current) return;
            applyServerSessionState(sessionId, fullState, true);
        }).catch((error) => console.error('Failed to read the session state', error));
    };

    useEffect(() => {
        // Stop following the previous session's run; it keeps running on the server.
        streamHandleRef.current?.detach();
        streamHandleRef.current = null;
        isRestoringRef.current = true;
        currentSessionIdRef.current = currentSession.id;
        replaceWithSnapshot(currentTranscript);
        dispatchRun({ type: 'session_reset' });
        setClarificationInput('');
        setSelectedClarificationOption(null);
        prevTurnsByKeyRef.current.clear();
        retryHandlersRef.current.clear();
        if (lastPublishedToolsRef.current.length > 0) {
            lastPublishedToolsRef.current = [];
            onUpdateToolsRef.current?.([]);
        }

        // A run may still be going (or waiting on a clarification): consume freshly fetched state
        // directly when SessionProvider just loaded this session, or probe lightweight session.state.
        const sessionId = currentSession.id;
        let superseded = false;
        const initial = initialSessionStateRef.current;
        if (initial) {
            appliedInitialStateRef.current = initial;
            applyServerSessionState(sessionId, initial, false);
        } else {
            appliedInitialStateRef.current = null;
            resumeServerRun(sessionId, () => superseded);
        }
        return () => {
            superseded = true;
            if (dirtyTranscriptRef.current) {
                dirtyTranscriptRef.current = false;
                setCurrentTranscriptRef.current(sessionId, messagesRef.current.map(toSnapshotMessage));
            }
        };
    }, [currentSession.id, replaceWithSnapshot]);

    useEffect(() => {
        if (!initialSessionState || appliedInitialStateRef.current === initialSessionState) return;
        if (currentSessionIdRef.current !== currentSession.id || streamHandleRef.current) return;
        appliedInitialStateRef.current = initialSessionState;
        applyServerSessionStateRef.current(currentSession.id, initialSessionState, true);
    }, [currentSession.id, initialSessionState]);

    // A run this view did not follow (a phone through a message channel, another window) began or
    // ended in the open session: follow it as on opening the session, or load what it committed.
    // The end of a run this view followed itself is skipped: followRun already showed all of it.
    useEffect(() => {
        if (!runActivity || runActivity.sessionId !== currentSession.id || streamHandleRef.current) return;
        const sessionId = currentSession.id;
        if (runActivity.phase === 'finished') {
            const followed = followedRunEndRef.current;
            followedRunEndRef.current = null;
            if (followed && followed.sessionId === sessionId && Date.now() - followed.at < FOLLOWED_RUN_END_WINDOW_MS) return;
            void resyncFromServer(sessionId);
            return;
        }
        let superseded = false;
        resumeServerRun(sessionId, () => superseded);
        return () => { superseded = true; };
    }, [runActivity]);

    useEffect(() => {
        if (isRestoringRef.current) {
            isRestoringRef.current = false;
            dirtyTranscriptRef.current = false;
            lastSyncedMessagesRef.current = messages;
            return;
        }
        if (isStreaming) {
            dirtyTranscriptRef.current = true;
            return;
        }
        if (dirtyTranscriptRef.current || messages !== lastSyncedMessagesRef.current) {
            dirtyTranscriptRef.current = false;
            lastSyncedMessagesRef.current = messages;
            setCurrentTranscript(currentSessionIdRef.current, messages.map(toSnapshotMessage));
        }
    }, [messages, isStreaming, setCurrentTranscript]);

    const chatItems = useMemo(() => {
        const rawItems = groupIntoTurns<UserMessage, AgentMessage>(messages);
        // A run that has not produced a step yet still shows that it is working.
        const last = rawItems[rawItems.length - 1];
        if ((isStreaming || runReason === 'error' || runReason === 'interrupted' || runReason === 'rejected') && last?.kind === 'user') {
            rawItems.push({ kind: 'turn', key: `turn-${last.message.id}`, ...(last.message.timestamp !== undefined ? { startedAt: last.message.timestamp } : {}), agents: [] });
        }
        const prevTurns = prevTurnsByKeyRef.current;
        const nextTurns = new Map<string, Extract<ChatItem<UserMessage, AgentMessage>, { kind: 'turn' }>>();
        const stabilized = rawItems.map((item) => {
            if (item.kind !== 'turn') return item;
            const prev = prevTurns.get(item.key);
            if (
                prev
                && prev.startedAt === item.startedAt
                && prev.agents.length === item.agents.length
                && prev.agents.every((agent, idx) => agent === item.agents[idx])
            ) {
                nextTurns.set(item.key, prev);
                return prev;
            }
            nextTurns.set(item.key, item);
            return item;
        });
        prevTurnsByKeyRef.current = nextTurns;
        return stabilized;
    }, [messages, isStreaming, runReason]);

    const allTools = useMemo<ToolData[]>(() => (
        chatItems.flatMap((item) => {
            if (item.kind !== 'turn') return [];
            return item.agents.flatMap((message) => (
                Object.values(message.toolCallsById).map((tool) => ({
                    toolCallId: tool.toolCallId,
                    messageId: message.messageId,
                    turnKey: item.key,
                    name: tool.name,
                    args: tool.arguments,
                    result: tool.result,
                    details: tool.details,
                    status: tool.status,
                    widgetId: tool.widgetId,
                    widget: tool.widgetId ? message.widgetsById[tool.widgetId] : undefined,
                }))
            ));
        })
    ), [chatItems]);

    useEffect(() => {
        if (areToolListsEqual(lastPublishedToolsRef.current, allTools)) {
            return;
        }
        const becameNonEmpty = !hasTools && allTools.length > 0;
        const becameEmpty = hasTools && allTools.length === 0;
        if (!isToolPanelOpen && !becameNonEmpty && !becameEmpty) {
            return;
        }
        lastPublishedToolsRef.current = allTools;
        onUpdateToolsRef.current?.(allTools);
    }, [allTools, isToolPanelOpen, hasTools]);

    useEffect(() => {
        if (shouldAutoScroll && messages.length > 0) {
            messagesEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'instant' : 'smooth' });
        }
    }, [messages, shouldAutoScroll, pendingClarification, isStreaming]);

    // 订阅来自 GlobalPreviewModal 校验后的预览消息（用于 HTML 看板下钻与回退）
    useEffect(() => {
        if (!subscribePreviewMessage) return undefined;
        const originSessionId = currentSession.id;
        let cancelled = false;
        let sendTimer: ReturnType<typeof setTimeout> | null = null;
        const scheduleSend = (prompt: string) => {
            if (cancelled || currentSessionIdRef.current !== originSessionId) return;
            if (sendTimer !== null) clearTimeout(sendTimer);
            composerRef.current?.setDraft(prompt);
            sendTimer = setTimeout(() => {
                sendTimer = null;
                if (cancelled || currentSessionIdRef.current !== originSessionId) return;
                void handleSendRef.current(prompt, undefined, originSessionId);
            }, 100);
        };
        const unsubscribe = subscribePreviewMessage((message) => {
            if (cancelled || currentSessionIdRef.current !== originSessionId) return;
            if (!message || typeof message !== 'object') return;

            if (message.type === 'drill_down') {
                const chartTitle = readPreviewField(message.chartTitle);
                const value = readPreviewField(message.value);
                const dimension = readPreviewField(message.dimension);
                if (!chartTitle || !value || !dimension) return;
                const drillMessage = formatTemplate(tRef.current('chat.drillDownPrompt'), {
                    chartTitle,
                    value,
                    dimension,
                });
                scheduleSend(drillMessage);
            } else if (message.type === 'navigate_back') {
                const targetLevel = readPreviewField(message.targetLevel);
                if (!targetLevel) return;
                const backMessage = formatTemplate(tRef.current('chat.navigateBackPrompt'), {
                    targetLevel,
                });
                scheduleSend(backMessage);
            }
        });

        return () => {
            cancelled = true;
            unsubscribe();
            if (sendTimer !== null) {
                clearTimeout(sendTimer);
                sendTimer = null;
                composerRef.current?.clear();
            }
        };
    }, [subscribePreviewMessage, currentSession.id]);

    const handleScroll = () => {
        if (!chatContainerRef.current) return;
        const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
        setShouldAutoScroll(scrollHeight - scrollTop - clientHeight < 100);
    };

    const ensureBufferedAgentMessage = (messageId: string) => {
        if (!agentBufferRef.current[messageId]) {
            agentBufferRef.current[messageId] = createLocalAgentMessage(messageId);
        }
        return agentBufferRef.current[messageId];
    };

    const flushBufferedMessage = (messageId: string) => {
        const buffered = agentBufferRef.current[messageId];
        if (!buffered) return;
        const snapshot: AgentMessage = {
            ...buffered,
            toolCallsById: { ...buffered.toolCallsById },
            widgetsById: { ...buffered.widgetsById },
            skillActivations: [...buffered.skillActivations],
            visitedStages: [...buffered.visitedStages],
        };
        setMessages((prev) => {
            const index = prev.findIndex((msg) => msg.role === 'agent' && msg.messageId === messageId);
            const empty = isAgentMessageEmpty(snapshot);
            if (index === -1) {
                return empty ? prev : [...prev, snapshot];
            }
            if (empty) {
                return prev.filter((msg) => !(msg.role === 'agent' && msg.messageId === messageId));
            }
            const next = [...prev];
            next[index] = snapshot;
            return next;
        });
    };

    const flushAllBuffers = () => {
        Object.keys(agentBufferRef.current).forEach(flushBufferedMessage);
    };

    const markTerminalReason = (reason: Exclude<AgentTerminalReason, null>) => {
        const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current;
        if (!targetId) {
            return;
        }
        const message = ensureBufferedAgentMessage(targetId);
        agentBufferRef.current[targetId] = setTerminalReason(message, reason);
        flushBufferedMessage(targetId);
    };

    const promoteStage = (messageId: string, stage: AgentProgressStage) => {
        const message = ensureBufferedAgentMessage(messageId);
        agentBufferRef.current[messageId] = advanceStage(message, stage);
    };

    const handleStop = async () => {
        if (!isStreaming) return;
        setActionError(null);
        try {
            await stopAgentViaRuntime(currentSession.id);
        } catch (err) {
            console.error('Failed to stop agent:', err);
            const detail = getErrorMessage(err, '');
            setActionError(detail ? `${t('chat.stopFailed')}: ${detail}` : t('chat.stopFailed'));
        }
    };

    const uploadFiles = async (files: File[]) => {
        if (files.length === 0 || isUploading || isStreaming || Boolean(pendingClarification)) return;

        setIsUploading(true);
        setUploadError(null);
        setActionError(null);
        const uploadedPaths: string[] = [];
        try {
            for (const file of files) {
                const uploaded = await uploadWorkspaceFile(file, currentSession.id);
                uploadedPaths.push(uploaded.relative_path);
            }
        } catch (err) {
            console.error('Failed to upload files:', err);
            const detail = getErrorMessage(err, '');
            const base = t('chat.uploadFailed');
            setUploadError(detail && detail !== 'Failed to upload file' && detail !== base ? `${base}: ${detail}` : base);
        } finally {
            // Keep whatever did upload attached, even when a later file failed.
            if (uploadedPaths.length > 0) {
                setAttachedFiles([...attachedFiles, ...uploadedPaths]);
                window.dispatchEvent(new CustomEvent('workspace_updated'));
            }
            setIsUploading(false);
        }
    };

    /** `retry` re-sends an earlier prompt with its own attachments and leaves the current draft alone. */
    const handleSend = async (rawContent: string, retry?: { attachments: string[] }, expectedSessionId?: string) => {
        if (expectedSessionId && expectedSessionId !== currentSession.id) return;
        const content = rawContent.trim();
        if (!content) return;

        void currentSession.id;
        // Attachments go with a new prompt; a steer while running carries text only.
        const attachments = isStreaming ? [] : retry ? [...retry.attachments] : [...attachedFiles];
        const userMsg: UserMessage = {
            id: `user-${Date.now()}`,
            role: 'user',
            timestamp: Date.now(),
            content,
            ...(attachments.length > 0 ? { attachments } : {}),
        };

        const nextMessages = [...messagesRef.current, userMsg];
        setMessages((prev) => [...prev, userMsg]);
        lastSyncedMessagesRef.current = nextMessages;
        dirtyTranscriptRef.current = false;
        setCurrentTranscript(currentSession.id, nextMessages.map(toSnapshotMessage));
        if (!retry) composerRef.current?.clear();
        setShouldAutoScroll(true);

        if (isStreaming) {
            flushAllBuffers();
            setActionError(null);
            try {
                await steerAgentViaRuntime(content, currentSession.id);
            } catch (err) {
                console.error('Failed to steer agent:', err);
                const detail = getErrorMessage(err, '');
                setActionError(detail ? `${t('chat.steerFailed')}: ${detail}` : t('chat.steerFailed'));
            }
            return;
        }

        setActionError(null);
        setClarificationError(null);
        dispatchRun({ type: 'run_started' });
        setClarificationInput('');
        setSelectedClarificationOption(null);
        activeAgentMessageIdRef.current = null;
        pendingAgentMessageIdRef.current = `pending-${Date.now()}`;
        promoteStage(pendingAgentMessageIdRef.current, 'sent');
        flushBufferedMessage(pendingAgentMessageIdRef.current);

        if (!retry && attachments.length > 0) clearAttachedFiles();
        followRun(currentSession.id, (onEvent, onError, onFinish, sessionId, stream) => sendChatViaRuntime(content, onEvent, onError, onFinish, sessionId, stream, attachments));
    };

    useEffect(() => {
        handleSendRef.current = handleSend;
    });

    /**
     * Streams one run into the conversation: a new prompt, or a run that was
     * already running when the session was opened. `lostEvents` means the
     * live view starts incomplete, so the transcript is reloaded when it ends.
     */
    const followRun = (runSessionId: string, start: RunStreamStarter, lostEvents = false) => {
        let lastUpdateTime = Date.now();
        let flushTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleFlush = (messageId?: string, immediate = false) => {
            if (!messageId) return;
            const now = Date.now();
            if (immediate || now - lastUpdateTime > 60) {
                flushBufferedMessage(messageId);
                lastUpdateTime = now;
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = null;
                }
                return;
            }
            if (!flushTimer) {
                flushTimer = setTimeout(() => {
                    flushBufferedMessage(messageId);
                    lastUpdateTime = Date.now();
                    flushTimer = null;
                }, 60);
            }
        };

        let streamLostEvents = lostEvents;
        // eslint-disable-next-line prefer-const
        let handle!: RuntimeChatHandle;
        const current = () => streamHandleRef.current === handle && currentSessionIdRef.current === runSessionId;
        handle = start(
            (event: SSEEvent) => {
                if (!current() || (event.session_id && event.session_id !== currentSessionIdRef.current)) {
                    return;
                }

                if (event.type === 'workspace_updated') {
                    window.dispatchEvent(new CustomEvent('workspace_updated'));
                    return;
                }

                if (event.type === 'clarification_request') {
                    dispatchRun({
                        type: 'clarification_requested',
                        request: {
                            clarification_id: event.clarification_id,
                            question: event.question,
                            options: event.options || [],
                        },
                    });
                    setClarificationInput('');
                    setSelectedClarificationOption(null);
                    setShouldAutoScroll(true);
                    return;
                }

                if (event.type === 'clarification_settled') {
                    dispatchRun({ type: 'clarification_settled', clarificationId: event.clarification_id });
                    setClarificationInput('');
                    setSelectedClarificationOption(null);
                    return;
                }

                if (event.type === 'status') {
                    const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current;
                    if (!targetId) {
                        return;
                    }
                    const targetMessage = ensureBufferedAgentMessage(targetId);
                    targetMessage.statusNotice = event.message || event.phase;
                    scheduleFlush(targetId, true);
                    return;
                }

                if (event.type === 'auto_retry') {
                    const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current;
                    if (!targetId) {
                        return;
                    }
                    const targetMessage = ensureBufferedAgentMessage(targetId);
                    targetMessage.retryNotice = formatTemplate(t('chat.retryNotice'), {
                        operation: event.operation,
                        attempt: String(event.attempt),
                        max: String(event.max_attempts),
                        delay: String(event.delay_seconds),
                    });
                    scheduleFlush(targetId, true);
                    return;
                }

                if (event.type === 'done') {
                    dispatchRun({ type: 'terminal_reported', reason: event.reason });
                    setClarificationInput('');
                    setSelectedClarificationOption(null);
                    markTerminalReason(event.reason);
                    flushAllBuffers();
                    return;
                }

                if (event.type === 'error') {
                    dispatchRun({ type: 'terminal_reported', reason: 'error' });
                    const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current ?? `error-${Date.now()}`;
                    activeAgentMessageIdRef.current = targetId;
                    const message = ensureBufferedAgentMessage(targetId);
                    const advanced = setTerminalReason(advanceStage(message, 'generating_answer'), 'error');
                    const detail = getErrorMessage(event.error, '');
                    const errorBlock = detail
                        ? `**${t('chat.requestFailed')}**\n\n${detail}\n\n${t('chat.retryHint')}`
                        : `**${t('chat.requestFailed')}**\n\n${t('chat.retryHint')}`;
                    advanced.content += `${advanced.content ? '\n\n' : ''}${errorBlock}`;
                    agentBufferRef.current[targetId] = advanced;
                    scheduleFlush(targetId, true);
                    return;
                }

                if (event.type === 'progress') {
                    const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current;
                    if (!targetId) {
                        return;
                    }
                    promoteStage(targetId, event.stage);
                    scheduleFlush(targetId, true);
                    return;
                }

                if (event.type === 'message_start') {
                    const pendingId = pendingAgentMessageIdRef.current;
                    if (pendingId && pendingId !== event.message_id && agentBufferRef.current[pendingId]) {
                        const pendingBuffer = agentBufferRef.current[pendingId];
                        const renamedBuffer: AgentMessage = {
                            ...pendingBuffer,
                            id: `local-${event.message_id}`,
                            messageId: event.message_id,
                            visitedStages: [...pendingBuffer.visitedStages],
                        };
                        delete agentBufferRef.current[pendingId];
                        agentBufferRef.current[event.message_id] = renamedBuffer;
                        setMessages((prev) => prev.map((item) => (
                            item.role === 'agent' && item.messageId === pendingId
                                ? renamedBuffer
                                : item
                        )));
                    }
                    activeAgentMessageIdRef.current = event.message_id;
                    pendingAgentMessageIdRef.current = null;
                    ensureBufferedAgentMessage(event.message_id);
                    scheduleFlush(event.message_id, true);
                    return;
                }

                const targetMessageId = ('message_id' in event && event.message_id)
                    ? event.message_id
                    : (activeAgentMessageIdRef.current || pendingAgentMessageIdRef.current);
                if (!targetMessageId) return;

                const message = ensureBufferedAgentMessage(targetMessageId);

                if (event.type === 'text_delta') {
                    const advanced = advanceStage(message, 'generating_answer');
                    if (event.ephemeral) {
                        advanced.transientContent += event.content;
                    } else {
                        advanced.content += event.content;
                        advanced.transientContent = '';
                    }
                    agentBufferRef.current[targetMessageId] = advanced;
                    scheduleFlush(targetMessageId, false);
                    return;
                }

                if (event.type === 'reasoning_delta') {
                    const advanced = advanceStage(message, 'understanding');
                    advanced.reasoningContent += event.content;
                    agentBufferRef.current[targetMessageId] = advanced;
                    scheduleFlush(targetMessageId, false);
                    return;
                }

                if (event.type === 'tool_call') {
                    agentBufferRef.current[targetMessageId] = advanceStage(message, 'executing_query');
                    agentBufferRef.current[targetMessageId].toolCallsById[event.tool_call_id] = {
                        toolCallId: event.tool_call_id,
                        name: event.name,
                        arguments: event.arguments,
                        widgetId: event.widget_id ?? null,
                        status: 'calling',
                    };
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'tool_progress') {
                    const existing = message.toolCallsById[event.tool_call_id] || {
                        toolCallId: event.tool_call_id,
                        name: event.name,
                        arguments: {},
                        status: 'running' as const,
                    };
                    const phaseText: Record<typeof event.phase, string> = {
                        validating_sql: t('chat.phaseValidatingSql'),
                        running_query: t('chat.phaseRunningQuery'),
                        running: t('chat.phaseRunningTool'),
                        done: t('chat.phaseDoneTool'),
                        error: t('chat.phaseErrorTool'),
                    };
                    message.toolCallsById[event.tool_call_id] = {
                        ...existing,
                        name: event.name,
                        status: event.phase === 'done' ? 'done' : event.phase === 'error' ? 'error' : 'running',
                        progressText: `${phaseText[event.phase]}: ${event.name}`,
                    };
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'subagent_progress') {
                    const existing = message.toolCallsById[event.tool_call_id] || {
                        toolCallId: event.tool_call_id,
                        name: event.name,
                        arguments: {},
                        status: 'running' as const,
                    };
                    message.toolCallsById[event.tool_call_id] = { ...existing, subagentChildren: event.children };
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'widget') {
                    message.widgetsById[event.widget_id] = {
                        ...event.widget,
                        widget_id: event.widget_id,
                        status: 'ready',
                    };
                    const tool = message.toolCallsById[event.tool_call_id];
                    if (tool) {
                        tool.status = 'running';
                        tool.widgetId = event.widget_id;
                    }
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'widget_done') {
                    const tool = message.toolCallsById[event.tool_call_id];
                    if (tool) {
                        tool.status = 'done';
                    }
                    const widget = message.widgetsById[event.widget_id];
                    if (widget) {
                        widget.status = 'ready';
                    }
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'widget_error') {
                    const existing = message.widgetsById[event.widget_id] || {
                        widget_id: event.widget_id,
                        title: t('widgets.errorTitle'),
                        kind: 'rich_text',
                    };
                    message.widgetsById[event.widget_id] = {
                        ...existing,
                        status: 'error',
                        error: event.error,
                    } as WidgetSpec;
                    const tool = message.toolCallsById[event.tool_call_id];
                    if (tool) {
                        tool.status = 'error';
                        tool.widgetId = event.widget_id;
                    }
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'tool_result') {
                    message.toolCallsById[event.tool_call_id] = mergeToolResultState(
                        message.toolCallsById[event.tool_call_id],
                        event,
                    );
                    scheduleFlush(targetMessageId, true);
                    return;
                }

                if (event.type === 'skill_activated') {
                    const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current;
                    if (!targetId) return;
                    const targetMessage = ensureBufferedAgentMessage(targetId);
                    targetMessage.skillActivations = dedupeSkillActivations([
                        ...targetMessage.skillActivations,
                        {
                            name: event.skill.name,
                            description: event.skill.description,
                            when_to_use: event.skill.when_to_use,
                            location: event.skill.location,
                            source_scope: event.skill.source_scope,
                            granted_permissions: event.skill.granted_permissions,
                            model_override: event.skill.model_override,
                            ui_message: event.skill.ui_message,
                            source: event.skill.source,
                            command_text: event.skill.command_text,
                            skill_dir: event.skill.skill_dir,
                        },
                    ]);
                    scheduleFlush(targetId, true);
                }
            },
            (err) => {
                if (!current()) return;
                console.error('Chat error:', err);
                if (isModelNotConfiguredError(err)) onModelNotConfigured?.();
                const targetId = activeAgentMessageIdRef.current ?? pendingAgentMessageIdRef.current ?? `error-${Date.now()}`;
                activeAgentMessageIdRef.current = targetId;
                const message = ensureBufferedAgentMessage(targetId);
                const advanced = setTerminalReason(advanceStage(message, 'generating_answer'), 'error');
                const detail = getErrorMessage(err, '');
                const errorBlock = detail
                    ? `**${t('chat.requestFailed')}**\n\n${detail}\n\n${t('chat.retryHint')}`
                    : `**${t('chat.requestFailed')}**\n\n${t('chat.retryHint')}`;
                if (!advanced.content.includes(t('chat.requestFailed'))) {
                    advanced.content += `${advanced.content ? '\n\n' : ''}${errorBlock}`;
                }
                agentBufferRef.current[targetId] = advanced;
                // endRun stops following, so the onFinish that follows returns early: reload the lost events here.
                if (!endRun('error', true)) return;
                if (streamLostEvents) void resyncFromServer(runSessionId);
            },
            () => {
                if (!endRun()) return;
                if (streamLostEvents) void resyncFromServer(runSessionId);
            },
            runSessionId,
            {
                // Callbacks run after start() returned (the stream connects asynchronously), so `handle` is set.
                onResync: (reason) => {
                    streamLostEvents = true;
                    void resyncRun(runSessionId, handle, reason, endRun);
                },
                onConnectionChange: (state) => {
                    if (!current()) return;
                    if (state !== 'rejected') {
                        dispatchRun({ type: 'connection_changed', connection: state });
                        return;
                    }
                    // Retrying cannot help: stop following, and say why.
                    handle.detach();
                    endRun('rejected');
                },
            },
        );
        /** Every way a followed run ends locally: flush what was buffered and stop following. */
        function endRun(reason?: ChatRunReason | null, clearClarification = false): boolean {
            if (!current()) return false;
            if (flushTimer) {
                clearTimeout(flushTimer);
                flushTimer = null;
            }
            flushAllBuffers();
            dispatchRun({ type: 'run_ended', ...(reason !== undefined ? { reason } : {}), ...(clearClarification ? { clearClarification: true } : {}) });
            activeAgentMessageIdRef.current = null;
            pendingAgentMessageIdRef.current = null;
            streamHandleRef.current = null;
            followedRunEndRef.current = { sessionId: runSessionId, at: Date.now() };
            return true;
        }
        streamHandleRef.current = handle;
    };

    /**
     * After a resync, one session state read tells what became of the run
     * being followed. Still in progress: reload the conversation from that
     * state and follow on. Over (no run, or another one): the run ended while
     * its events were not followed, so the conversation is reloaded from the
     * server and the turn closes. Only a server restart makes that ending an
     * interruption; evicted events mean it finished normally. A run whose id
     * is not known yet (its prompt is still being dispatched) is left to the
     * dispatch.
     */
    const resyncRun = async (
        sessionId: string,
        handle: RuntimeChatHandle,
        reason: RuntimeResyncReason,
        endRun: (reason?: ChatRunReason | null, clearClarification?: boolean) => boolean,
    ) => {
        const current = () => streamHandleRef.current === handle && currentSessionIdRef.current === sessionId;
        let state: RuntimeSessionState | undefined;
        for (let attempt = 0; attempt < RESYNC_ATTEMPTS && current(); attempt += 1) {
            try {
                state = await getSessionStateViaRuntime(sessionId);
                break;
            } catch (error) {
                console.error('Failed to read the session state for a resync', error);
                if (attempt < RESYNC_ATTEMPTS - 1) await new Promise((resolve) => setTimeout(resolve, RESYNC_RETRY_MS * 2 ** attempt));
            }
        }
        if (!current()) return;
        const followed = handle.runId();
        if (state) {
            if (followed === undefined) return;
            if (state.inProgressRun?.runId === followed) {
                replaceWithSnapshot(state.messages);
                dirtyTranscriptRef.current = false;
                setCurrentTranscriptRef.current(sessionId, state.messages);
                return;
            }
        } else if (reason !== 'restarted') {
            // Unreadable after every attempt: only a restart is reason enough to stop following.
            return;
        }
        handle.detach();
        if (state) {
            replaceWithSnapshot(state.messages);
            dirtyTranscriptRef.current = false;
            setCurrentTranscriptRef.current(sessionId, state.messages);
        }
        // After a restart the run was cut off. Otherwise it ended unseen: the server's
        // transcript tells a failure; how else it ended is not known, so no status is claimed.
        const lastAgent = state?.messages.filter((message) => message.role === 'agent').at(-1);
        endRun(reason === 'restarted' ? 'interrupted' : lastAgent?.terminalReason === 'error' ? 'error' : null, true);
    };

    const handleSendRef = useRef(handleSend);
    handleSendRef.current = handleSend;
    const handleStopRef = useRef(handleStop);
    handleStopRef.current = handleStop;
    const uploadFilesRef = useRef(uploadFiles);
    uploadFilesRef.current = uploadFiles;

    const handleComposerSend = useCallback((content: string) => handleSendRef.current(content), []);
    const handleComposerStop = useCallback(() => handleStopRef.current(), []);
    const handleComposerUpload = useCallback((files: File[]) => uploadFilesRef.current(files), []);

    const toolLabel = useCallback((tool: ToolCallState) => getToolHintLabel(tool, t, language), [t, language]);
    const skillLabel = useCallback((skill: { name: string; source?: string; command_text?: string; location?: string }) => (
        getSkillHintLabel(skill as SkillActivation, t)
    ), [t]);
    const getRetryHandler = useCallback((turnKey: string, userMessage: UserMessage) => {
        const cached = retryHandlersRef.current.get(turnKey);
        if (cached && cached.userMessage === userMessage) {
            return cached.handler;
        }
        const handler = () => {
            void handleSendRef.current(userMessage.content, { attachments: userMessage.attachments ?? [] });
        };
        retryHandlersRef.current.set(turnKey, { userMessage, handler });
        return handler;
    }, []);

    const setupLocked = !setupDone;
    const mainComposerLocked = Boolean(pendingClarification) || setupLocked;
    const effectiveClarificationAnswer = (selectedClarificationOption !== null ? selectedClarificationOption : clarificationInput).trim();

    const handleSubmitClarification = async (answerText?: string) => {
        if (!pendingClarification || isSubmittingClarification) return;
        const answer = (answerText ?? (selectedClarificationOption !== null ? selectedClarificationOption : clarificationInput)).trim();
        if (!answer) return;

        dispatchRun({ type: 'clarification_submitting', submitting: true });
        setClarificationError(null);
        try {
            // The answer reaches the agent as the tool result; it is not a chat turn.
            await answerClarificationViaRuntime(pendingClarification.clarification_id, answer, currentSession.id);
            dispatchRun({ type: 'clarification_answered', clarificationId: pendingClarification.clarification_id });
            setClarificationInput('');
            setSelectedClarificationOption(null);
        } catch (err) {
            console.error('Failed to answer clarification:', err);
            const detail = getErrorMessage(err, '');
            setClarificationError(detail ? `${t('chat.clarificationFailed')}: ${detail}` : t('chat.clarificationFailed'));
        } finally {
            dispatchRun({ type: 'clarification_submitting', submitting: false });
        }
    };

    const handleClarificationKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void handleSubmitClarification();
        }
    };

    const latestAgentMessage = [...messages].reverse().find((message): message is AgentMessage => message.role === 'agent');
    // One notice for the latest turn: the run was interrupted, or its event stream is down.
    const turnNotice = runReason === 'interrupted'
        ? t('chat.runInterrupted')
        : runReason === 'rejected'
            ? t('chat.streamRejected')
            : !isStreaming || streamConnection === 'connected'
                ? ''
                : t(streamConnection === 'disconnected' ? 'chat.streamDisconnected' : 'chat.streamReconnecting');
    const liveStatus = runReason === 'error'
        ? `${t('chat.requestFailed')} ${t('chat.retryHint')}`
        : turnNotice || latestAgentMessage?.statusNotice || latestAgentMessage?.retryNotice;

    const handleDragEnter = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        if (!isStreaming && !mainComposerLocked) {
            setIsDraggingOver(true);
        }
    };

    const handleDragOver = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
    };

    const handleDragLeave = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
            setIsDraggingOver(false);
        }
    };

    const handleDrop = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current = 0;
        setIsDraggingOver(false);
        if (isStreaming || mainComposerLocked) return;
        if (event.dataTransfer.files.length > 0) {
            void uploadFiles(Array.from(event.dataTransfer.files));
        }
    };

    return (
        <section
            className="relative flex h-full min-w-0 flex-auto flex-col overflow-hidden bg-transparent"
            aria-labelledby="chat-page-title"
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-[var(--frame-surface)] px-6 text-ui-base font-medium text-body max-[720px]:pr-3 max-[720px]:pl-11">
                <h1 id="chat-page-title" className="sr-only">{t('chat.pageTitle')}</h1>
                <div className="flex min-w-0 flex-auto items-center gap-2 overflow-hidden max-[480px]:gap-[5px]">
                    <span className="-ml-1 inline-flex items-center justify-center p-1 text-body" aria-hidden="true">
                        <AgentOrbitIcon
                            size={32}
                            className={`shrink-0 transition-colors ${isStreaming ? 'text-brand' : 'text-faint'}`}
                            animated={isStreaming}
                        />
                    </span>
                    <span className="shrink-0 font-bold tracking-[-0.02em] whitespace-nowrap text-foreground">{t('chat.breadcrumbRoot')}</span>
                    {currentTask.name === currentSession.name ? (
                        <>
                            <span className="mx-1 shrink-0 text-border-strong">/</span>
                            <span className="max-w-[340px] min-w-0 shrink truncate font-medium max-[480px]:max-w-[140px]">{currentSession.name}</span>
                        </>
                    ) : (
                        <>
                            <span className="mx-1 shrink-0 text-border-strong">/</span>
                            <span className="max-w-[180px] truncate text-body max-[480px]:max-w-[76px]">{currentTask.name}</span>
                            <span className="mx-1 shrink-0 text-border-strong">/</span>
                            <span className="max-w-[340px] min-w-0 shrink truncate font-medium max-[480px]:max-w-[76px]">{currentSession.name}</span>
                        </>
                    )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                    {activeDatabaseLabel && (
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            onClick={() => readiness.openSettings('database')}
                            aria-label={t('chat.activeDatabaseAria').replace('{name}', () => activeDatabaseLabel)}
                            title={activeDatabaseLabel}
                            className="inline-flex h-7 max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-paper px-2.5 text-xs font-medium text-body transition-colors hover:border-border-strong hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand max-[480px]:max-w-[120px]"
                        >
                            <Database size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="min-w-0 truncate">{activeDatabaseLabel}</span>
                        </Button>
                    )}
                    {onToggleFilesDrawer && (
                        <Button
                            ref={filesDrawerToggleRef}
                            type="button"
                            variant="unstyled"
                            size="none"
                            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-[background-color,border-color,color,transform] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 ${isFilesDrawerOpen ? 'border-brand/25 bg-brand-soft text-brand' : 'border-transparent bg-transparent text-muted-foreground pointer-fine:hover:bg-hover pointer-fine:hover:text-foreground'}`}
                            onClick={onToggleFilesDrawer}
                            aria-pressed={isFilesDrawerOpen}
                            aria-label={isFilesDrawerOpen ? t('files.closeDrawer') : t('files.openDrawer')}
                        >
                            <Folder size={15} aria-hidden="true" />
                            <span className="max-[480px]:hidden">{t('files.toggle')}</span>
                        </Button>
                    )}
                    <Button
                        ref={toolPanelToggleRef}
                        type="button"
                        variant="unstyled"
                        size="none"
                        className={`group/details inline-flex h-[34px] shrink-0 cursor-pointer items-center gap-0 rounded-none border-0 bg-transparent px-2 whitespace-nowrap transition-[background-color,border-color,color,transform] focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-45 enabled:active:scale-[0.97] motion-reduce:transition-none motion-reduce:enabled:active:scale-100 ${isToolPanelOpen ? 'text-brand' : 'text-muted-foreground pointer-fine:enabled:hover:text-foreground'}`}
                        onClick={onToggleToolPanel}
                        aria-pressed={isToolPanelOpen}
                        disabled={!hasTools && !isToolPanelOpen}
                        aria-label={isToolPanelOpen ? t('chat.closeDetails') : t('chat.openDetails')}
                    >
                        <IdCard size={17} aria-hidden="true" />
                        <span className="inline-block max-w-0 overflow-hidden text-ui-sm whitespace-nowrap opacity-0 transition-[max-width,opacity,margin] group-focus-visible/details:ml-1.5 group-focus-visible/details:max-w-[8em] group-focus-visible/details:opacity-100 group-enabled/details:group-hover/details:ml-1.5 group-enabled/details:group-hover/details:max-w-[8em] group-enabled/details:group-hover/details:opacity-100 motion-reduce:transition-none max-[720px]:hidden" aria-hidden="true">{t('chat.details')}</span>
                    </Button>
                </div>
            </header>
            <div className="sr-only" role={runReason === 'error' ? 'alert' : 'status'} aria-live={runReason === 'error' ? 'assertive' : 'polite'} aria-atomic="true">
                {liveStatus}
            </div>

            <div className="relative flex min-h-0 flex-1 flex-col">
            <div
                ref={chatContainerRef}
                onScroll={handleScroll}
                className="scrollable-area flex min-h-0 flex-1 flex-col gap-8 bg-[var(--frame-surface)] py-6 pr-7 pl-6 [scrollbar-gutter:stable] max-[720px]:gap-5 max-[720px]:py-4 max-[720px]:pr-4 max-[720px]:pl-3"
            >
                {messages.length === 0 && (
                    <div className={`${setupDone ? 'mt-[clamp(40px,9vh,96px)]' : 'mt-[clamp(8px,3vh,32px)]'} flex w-[min(720px,100%)] flex-col gap-2.5 self-center`}>
                        {setupDone ? (<>
                        <span className="animate-rise-sm font-mono text-xs text-faint motion-reduce:animate-none" aria-hidden="true">-- {t('chat.starterCaption')}</span>
                        <h2 className="m-0 animate-rise-sm text-display-md leading-[1.2] font-[650] tracking-[-0.02em] text-balance text-foreground [animation-delay:40ms] [animation-duration:480ms] motion-reduce:animate-none">{t('chat.starterTitle')}</h2>
                        <p className="m-0 animate-rise-sm text-sm leading-[1.65] text-pretty text-muted-foreground [animation-delay:80ms] [animation-duration:480ms] motion-reduce:animate-none">{t('chat.starterHint')}</p>
                        </>) : (<>
                        <SetupChecklist onStartSetup={onStartSetup} />
                        <p className="m-0 mt-5 text-ui-sm text-faint">{t('setup.examplesLocked')}</p>
                        </>)}
                        {/* On the sample database its own introduction and questions replace the general starters, which are written for the user's data. */}
                        {setupDone && usingSample ? (
                            <SampleDatabaseIntro onPick={(question) => composerRef.current?.setDraft(question, { focus: true })} />
                        ) : (
                        <div className={`grid grid-cols-2 gap-2.5 max-[720px]:grid-cols-1 ${setupDone ? 'mt-[22px]' : 'opacity-50'}`}>
                            {STARTER_PROMPTS.map((kind, index) => (
                                <Button
                                    key={kind}
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className="group/starter relative flex min-h-[92px] [font:inherit] animate-rise-sm cursor-pointer flex-col disabled:pointer-events-none items-start gap-2 rounded-xl border border-border bg-background py-4 pr-11 pl-[18px] text-left text-foreground transition-[border-color,box-shadow,transform,background-color] [animation-delay:calc(140ms+var(--i)*60ms)] [animation-duration:480ms] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.985] motion-reduce:animate-none motion-reduce:transition-none max-[720px]:min-h-0 pointer-fine:hover:-translate-y-0.5 pointer-fine:hover:border-input pointer-fine:hover:bg-paper pointer-fine:hover:shadow-card-hover"
                                    style={{ '--i': index } as React.CSSProperties}
                                    disabled={!setupDone}
                                    onClick={() => {
                                        // Examples are generic; the user adapts one to their own data before sending.
                                        composerRef.current?.setDraft(t(`chat.starter.${kind}.prompt`), { focus: true });
                                    }}
                                >
                                    <span className="inline-flex items-baseline gap-2 text-xs font-semibold text-muted-foreground">
                                        <span className="font-mono text-2xs font-medium text-brand" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                                        {t(`chat.starter.${kind}.label`)}
                                    </span>
                                    <span className="text-ui-md leading-[1.55] text-foreground">{t(`chat.starter.${kind}.prompt`)}</span>
                                    <ChevronRight size={16} className="absolute right-4 bottom-4 -translate-x-1.5 text-faint opacity-0 transition-[opacity,transform,color] group-focus-visible/starter:translate-x-0 group-focus-visible/starter:opacity-100 motion-reduce:transition-none max-[720px]:top-1/2 max-[720px]:bottom-auto max-[720px]:-mt-[7px] max-[720px]:translate-x-0 max-[720px]:opacity-100 pointer-fine:group-hover/starter:translate-x-0 pointer-fine:group-hover/starter:text-brand pointer-fine:group-hover/starter:opacity-100" aria-hidden="true" />
                                </Button>
                            ))}
                        </div>
                        )}
                    </div>
                )}

                {chatItems.map((item, index) => (
                    item.kind === 'user' ? (() => {
                        const userTime = formatMessageTime(item.message.timestamp);
                        return (
                            <div key={item.message.id} className={USER_ROW} data-message-role="user">
                                <div className="flex min-w-0 flex-col items-end gap-1.5">
                                    <div className="flex flex-col rounded-[var(--bubble-radius)] border-0 bg-[var(--bubble-bg)] px-4 py-3 text-ui-md leading-[1.6] wrap-anywhere whitespace-pre-wrap text-foreground shadow-none in-[:lang(zh-CN)]:leading-[1.75]">
                                        <span>{item.message.content}</span>
                                        {userTime && (
                                            <time
                                                dateTime={new Date(item.message.timestamp!).toISOString()}
                                                className="mt-1 self-end text-2xs leading-none text-muted-foreground tabular-nums"
                                            >
                                                {userTime}
                                            </time>
                                        )}
                                    </div>
                                    {item.message.attachments && item.message.attachments.length > 0 && (
                                        <ul className="m-0 flex list-none flex-wrap justify-end gap-1.5 p-0" aria-label={t('chat.attachedFiles')}>
                                            {item.message.attachments.map((file) => (
                                                <li key={file} className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-border bg-background py-1 pr-2 pl-2.5 text-ui-sm text-body [&>span]:min-w-0 [&>span]:truncate" title={file}>
                                                    <FileIcon filename={file} size={14} />
                                                    <span>{file}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            </div>
                        );
                    })() : (() => {
                        const prevItem = index > 0 ? chatItems[index - 1] : undefined;
                        const retryUserMessage = prevItem?.kind === 'user' && prevItem.message.content ? prevItem.message : undefined;
                        return (
                            <AgentTurn
                                key={item.key}
                                turnKey={item.key}
                                agents={item.agents}
                                running={isStreaming && index === chatItems.length - 1}
                                startedAt={item.startedAt}
                                currentSessionId={currentSession.id}
                                connectionNotice={index === chatItems.length - 1 ? turnNotice : ''}
                                toolLabel={toolLabel}
                                skillLabel={skillLabel}
                                onOpenToolPanel={onOpenToolPanel}
                                onRetry={retryUserMessage && !isStreaming && !mainComposerLocked ? getRetryHandler(item.key, retryUserMessage) : undefined}
                            />
                        );
                    })()
                ))}

                <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
                    {pendingClarification ? `${t('chat.clarificationTitle')}${t('common.colon')}${pendingClarification.question}` : ''}
                </div>

                {pendingClarification && (
                    <div className={AGENT_ROW}>
                        <div className={MESSAGE_COLUMN}>
                            <div className="rounded-[var(--bubble-radius)] bg-[var(--bubble-bg)] px-3.5 py-3">
                                <div className="mb-1 text-xs font-semibold text-brand">{t('chat.clarificationTitle')}</div>
                                <div className="text-ui-md leading-[1.6] wrap-anywhere whitespace-pre-wrap text-foreground">{pendingClarification.question}</div>
                                {pendingClarification.options.length > 0 && (
                                    <ToggleGroup
                                        orientation="vertical"
                                        multiple={false}
                                        value={selectedClarificationOption ? [selectedClarificationOption] : []}
                                        onValueChange={(nextValue) => {
                                            setSelectedClarificationOption(nextValue[0] ?? null);
                                        }}
                                        disabled={isSubmittingClarification}
                                        aria-label={t('chat.clarificationOptions')}
                                        className="mt-2.5 flex w-full flex-col gap-1.5"
                                    >
                                        {pendingClarification.options.map((option) => {
                                            const isSelected = selectedClarificationOption === option;
                                            return (
                                                <ToggleGroupItem
                                                    key={option}
                                                    value={option}
                                                    className={`group/option flex h-auto min-w-0 w-full cursor-pointer items-start justify-start gap-2.5 whitespace-normal rounded-[var(--radius-sm)] border px-3 py-2 text-left text-sm font-normal leading-normal text-foreground transition-[border-color,background-color] disabled:cursor-not-allowed disabled:opacity-58 motion-reduce:transition-none ${isSelected ? 'border-brand/50 bg-brand-soft hover:bg-brand-soft aria-pressed:bg-brand-soft' : 'border-border bg-[var(--frame-surface)] hover:bg-[var(--frame-surface)] enabled:hover:border-border-strong'}`}
                                                >
                                                    <span className={`mt-[3px] size-3.5 shrink-0 rounded-full transition-[border-color,border-width] motion-reduce:transition-none ${isSelected ? 'border-4 border-brand' : 'border-[1.5px] border-border-strong'}`} aria-hidden="true" />
                                                    <span>{option}</span>
                                                </ToggleGroupItem>
                                            );
                                        })}
                                    </ToggleGroup>
                                )}
                                <div className="mt-2.5 flex items-end gap-2 rounded-md border border-border bg-[var(--frame-surface)] py-1.5 pr-1.5 pl-3 transition-[border-color,box-shadow] focus-within:border-brand/36 focus-within:shadow-[var(--shadow-ring)] motion-reduce:transition-none">
                                    <Textarea
                                        ref={clarificationInputRef}
                                        className="max-h-40 min-h-9 flex-1 resize-none rounded-none border-0 bg-transparent px-0 py-[7px] text-sm leading-normal text-foreground shadow-none outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:border-transparent focus-visible:ring-0"
                                        rows={1}
                                        value={clarificationInput}
                                        onChange={(e) => setClarificationInput(e.target.value)}
                                        onKeyDown={handleClarificationKeyDown}
                                        aria-label={t('chat.inputAnswer')}
                                        placeholder={selectedClarificationOption !== null ? t('chat.clarificationOptionSelectedHint') : t('chat.inputAnswer')}
                                        disabled={isSubmittingClarification}
                                    />
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        className={sendButton(effectiveClarificationAnswer ? 'ready' : 'idle', 'size-8 rounded-lg')}
                                        onClick={() => void handleSubmitClarification()}
                                        disabled={isSubmittingClarification || !effectiveClarificationAnswer}
                                        aria-label={isSubmittingClarification ? t('chat.submitting') : t('chat.submit')}
                                    >
                                        <Send size={16} aria-hidden="true" />
                                    </Button>
                                </div>
                                {clarificationError && (
                                    <div className="mt-2 text-ui-sm text-destructive" role="alert">
                                        {clarificationError}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                <div ref={messagesEndRef} />
            </div>
            {!shouldAutoScroll && messages.length > 0 && (
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    onClick={() => {
                        setShouldAutoScroll(true);
                        if (chatContainerRef.current) {
                            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
                        } else {
                            messagesEndRef.current?.scrollIntoView({ behavior: 'instant' });
                        }
                    }}
                    className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background/95 px-3 py-1.5 text-ui-sm font-medium text-foreground shadow-float backdrop-blur-xs transition-[transform,border-color,background-color] hover:border-border-strong hover:bg-paper active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none"
                >
                    <ArrowDown size={13} aria-hidden="true" />
                    <span>{t('chat.scrollToBottom')}</span>
                </Button>
            )}
            </div>

            <div className="bg-[var(--frame-surface)] px-11 pt-5 pb-7 max-[1100px]:px-7 max-[1100px]:pt-6 max-[1100px]:pb-8 max-[720px]:p-3">
                {attachedFiles.length > 0 && (
                    <ul className="m-0 mb-2 flex list-none flex-wrap gap-1.5 p-0" aria-label={t('chat.attachedFiles')}>
                        {attachedFiles.map((file) => (
                            <li key={file} className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-border bg-background py-1 pr-2 pl-2.5 text-ui-sm text-body [&>span]:min-w-0 [&>span]:truncate" title={file}>
                                <FileIcon filename={file} size={14} />
                                <span>{file}</span>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-sm border-0 bg-transparent text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    onClick={() => setAttachedFiles(attachedFiles.filter((item) => item !== file))}
                                    aria-label={t('chat.removeAttachment').replace('{name}', () => file)}
                                    title={t('chat.removeAttachment').replace('{name}', () => file)}
                                >
                                    <X size={12} />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                <div className="mb-2 flex items-center justify-between gap-4 text-xs text-muted-foreground max-[480px]:flex-col max-[480px]:items-start max-[480px]:gap-1">
                    {uploadError
                        ? <span className="text-destructive" role="alert">{uploadError}</span>
                        : actionError
                            ? <span className="text-destructive" role="alert">{actionError}</span>
                            : <span>{isStreaming ? t('chat.steerHint') : null}</span>}
                    {runReason && <span>{t('chat.status')}{t('common.colon')}{runReason === 'completed' ? t('tools.statusDone') : runReason === 'stopped' ? t('chat.stopped') : runReason === 'interrupted' || runReason === 'rejected' ? t('chat.interrupted') : t('tools.statusError')}</span>}
                </div>
                <ChatComposer
                    ref={composerRef}
                    isStreaming={isStreaming}
                    isUploading={isUploading}
                    clarificationLocked={Boolean(pendingClarification)}
                    setupLocked={setupLocked}
                    onSend={handleComposerSend}
                    onStop={handleComposerStop}
                    onUploadFiles={handleComposerUpload}
                />
            </div>
            {isDraggingOver && (
                <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand bg-brand-soft/90 text-brand backdrop-blur-[2px]">
                    <Upload size={26} aria-hidden="true" />
                    <span className="text-ui-md font-semibold">{t('chat.dropFilesHint')}</span>
                </div>
            )}
        </section>
    );
};

const ChatArea: React.FC<ChatAreaProps> = (props) => {
    const { currentTask, currentSession, initialSessionState, createSession, createTask, loadError, retryLoad } = useSession();
    const { t } = useLanguage();

    if (currentTask && currentSession) {
        const matchedInitialState = initialSessionState?.sessionId === currentSession.id
            ? initialSessionState.state
            : null;
        return (
            <ActiveChatArea
                {...props}
                activeTask={currentTask}
                activeSession={currentSession}
                initialSessionState={matchedInitialState}
            />
        );
    }

    return (
        <section className="relative flex h-full min-w-0 flex-auto flex-col overflow-hidden bg-transparent" aria-labelledby="chat-page-title">
            <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-[var(--frame-surface)] px-6 text-ui-base font-medium text-body max-[720px]:pr-3 max-[720px]:pl-11">
                <h1 id="chat-page-title" className="sr-only">{t('chat.pageTitle')}</h1>
                <div className="flex min-w-0 flex-auto items-center gap-2 overflow-hidden max-[480px]:gap-[5px]">
                    <span className="-ml-1 inline-flex items-center justify-center p-1 text-body" aria-hidden="true">
                        <AgentOrbitIcon size={32} className="shrink-0 text-faint" animated={false} />
                    </span>
                    <span className="shrink-0 font-bold tracking-[-0.02em] whitespace-nowrap text-foreground">{t('chat.breadcrumbRoot')}</span>
                    {currentTask && (
                        <>
                            <span className="mx-1 shrink-0 text-border-strong">/</span>
                            <span className="max-w-[180px] truncate text-body max-[480px]:max-w-[76px]">{currentTask.name}</span>
                        </>
                    )}
                </div>
            </header>
            {loadError ? (
                <div role="alert" className="mt-[88px] flex w-[min(520px,100%)] flex-col items-center gap-3.5 self-center rounded-xl border border-destructive/20 bg-background/80 px-[26px] py-[22px] text-center text-foreground shadow-[var(--shadow-inset-highlight)]">
                    <div className="font-semibold text-destructive">{t('session.loadFailed')}</div>
                    <div className="text-sm text-muted-foreground">{loadError}</div>
                    <Button type="button" variant="outline" onClick={retryLoad}>{t('common.retry')}</Button>
                </div>
            ) : (
                <div className="mt-[88px] flex w-[min(520px,100%)] flex-col items-center gap-3.5 self-center rounded-xl border border-warm-tint-border-subtle bg-background/58 px-[26px] py-[22px] text-center text-muted-foreground shadow-[var(--shadow-inset-highlight)]">
                    <div>{currentTask ? t('session.emptyPrompt') : t('task.emptyPrompt')}</div>
                    <Button type="button" variant="outline" onClick={() => void (currentTask ? createSession(currentTask.id) : createTask())}>
                        <Plus size={14} />
                        <span>{currentTask ? t('session.create') : t('task.startAsking')}</span>
                    </Button>
                </div>
            )}
        </section>
    );
};

export default ChatArea;
