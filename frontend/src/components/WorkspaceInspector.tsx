import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowLeft,
    Edit3,
    FileText,
    Loader2,
    Lock,
    Paperclip,
    Save,
    X,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast as notify } from 'sonner';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { KnowledgeFile } from '../api/client';
import {
    listKnowledgeViaRuntime,
    listWorkspaceFilesViaRuntime,
    readKnowledgeViaRuntime,
    saveKnowledgeViaRuntime,
} from '../api/runtime-client';
import { formatTemplate, useLanguage } from '../context/LanguageContext';
import { useReadiness } from '../hooks/useReadiness';
import { useSession } from '../hooks/useSession';
import ErrorBoundary from './common/ErrorBoundary';
import { FileIcon } from './FileIcons';
import { MARKDOWN_DOCUMENT } from './markdown-styles';
import { QuickSetupDrawer, type SetupDrawerStep } from './QuickSetupDrawer';
import { parseKnowledgeFrontmatter } from './Sidebar';
import ToolPanel, { type ToolData, type ToolPanelFocusTarget } from './ToolPanel';
import WorkspaceFilesDrawer from './WorkspaceFilesDrawer';

export type WorkspaceInspectorTab = 'overview' | 'trace' | 'files' | 'context' | 'setup';
export type WorkspaceInspectorMode = 'closed' | WorkspaceInspectorTab;

export interface KnowledgeInspectorTarget {
    file: KnowledgeFile;
    initialEditing?: boolean;
    seq: number;
}

export interface WorkspaceInspectorProps {
    activeTab: WorkspaceInspectorTab;
    onTabChange: (tab: WorkspaceInspectorTab) => void;
    onClose: () => void;
    tools: ToolData[];
    toolFocusTarget: ToolPanelFocusTarget | null;
    setupStep: SetupDrawerStep;
    onSetupStepChange: (step: SetupDrawerStep) => void;
    knowledgeTarget: KnowledgeInspectorTarget | null;
    onSelectKnowledgeTarget?: (target: KnowledgeInspectorTarget | null) => void;
    /** Registers a guard callback so outer dismissal (Escape / backdrop / toggle) respects unsaved Context edits. */
    closeGuardRef?: React.MutableRefObject<((proceed: () => void) => void) | null>;
}

const INSPECTOR_TABS: readonly { id: WorkspaceInspectorTab; labelKey: string }[] = [
    { id: 'overview', labelKey: 'inspector.tab.overview' },
    { id: 'trace', labelKey: 'inspector.tab.trace' },
    { id: 'files', labelKey: 'inspector.tab.files' },
    { id: 'context', labelKey: 'inspector.tab.context' },
    { id: 'setup', labelKey: 'inspector.tab.setup' },
];

const knowledgeLabel = (file: KnowledgeFile, t: (key: string) => string): string => (
    file.knowledgeId
        ? formatTemplate(t('common.knowledgeLabel'), { title: file.title ?? file.name, id: file.knowledgeId })
        : file.name
);

function formatCreatedAt(value?: string): string {
    if (!value) return '—';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '—';
    return parsed.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function getFileName(relativePath: string): string {
    const normalized = relativePath.replaceAll('\\', '/');
    return normalized.split('/').pop() || normalized;
}

interface OverviewTabProps {
    fileCount: number | null;
    onNavigateTab: (tab: WorkspaceInspectorTab) => void;
}

const OverviewTab: React.FC<OverviewTabProps> = ({ fileCount, onNavigateTab }) => {
    const { t } = useLanguage();
    const { currentTask, currentSession, currentTranscript, attachedFiles, runActivity } = useSession();
    const readiness = useReadiness();

    const isSessionRunning = Boolean(
        currentSession?.id
        && runActivity
        && typeof runActivity === 'object'
        && 'sessionId' in runActivity
        && runActivity.sessionId === currentSession.id
        && runActivity.phase === 'started',
    );

    const modelStatusLabel = readiness.model === 'ready'
        ? t('inspector.readiness.ready')
        : readiness.model === 'checking'
            ? t('inspector.readiness.checking')
            : t('inspector.readiness.missing');

    const databaseStatusLabel = readiness.database === 'ready'
        ? (readiness.databaseLabel || t('inspector.readiness.ready'))
        : readiness.database === 'checking'
            ? t('inspector.readiness.checking')
            : readiness.databaseProblem
                ? t('inspector.readiness.error')
                : t('inspector.readiness.missing');

    return (
        <div className="scrollable-area flex-1 bg-[var(--frame-surface)] px-[22px] py-5">
            <div className="space-y-5">
                <section aria-label={t('inspector.section.session')}>
                    <h3 className="m-0 mb-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('inspector.section.session')}
                    </h3>
                    <dl className="m-0 space-y-2.5 text-[13px]">
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.task')}</dt>
                            <dd className="m-0 truncate font-medium text-foreground" title={currentTask?.name}>
                                {currentTask?.name || '—'}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.session')}</dt>
                            <dd className="m-0 truncate font-medium text-foreground" title={currentSession?.name}>
                                {currentSession?.name || '—'}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.sessionId')}</dt>
                            <dd className="m-0 truncate font-mono text-[12px] text-body" title={currentSession?.id}>
                                {currentSession?.id || '—'}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.createdAt')}</dt>
                            <dd className="m-0 truncate text-body tabular-nums">
                                {formatCreatedAt(currentSession?.createdAt)}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.status')}</dt>
                            <dd className={cn('m-0 font-medium', isSessionRunning ? 'text-brand' : 'text-body')}>
                                {isSessionRunning ? t('inspector.status.running') : t('inspector.status.idle')}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.messages')}</dt>
                            <dd className="m-0 text-body tabular-nums">{currentTranscript.length}</dd>
                        </div>
                    </dl>
                </section>

                <hr aria-hidden="true" className="border-0 border-t border-border" />

                <section aria-label={t('inspector.section.environment')}>
                    <h3 className="m-0 mb-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('inspector.section.environment')}
                    </h3>
                    <dl className="m-0 space-y-2.5 text-[13px]">
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.model')}</dt>
                            <dd className="m-0 truncate text-foreground">
                                {readiness.model === 'missing' ? (
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        onClick={() => onNavigateTab('setup')}
                                        className="border-0 bg-transparent p-0 text-[13px] font-medium text-brand hover:underline"
                                    >
                                        {modelStatusLabel}
                                    </Button>
                                ) : (
                                    <span>{modelStatusLabel}</span>
                                )}
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.database')}</dt>
                            <dd className="m-0 truncate text-foreground" title={databaseStatusLabel}>
                                {readiness.database === 'missing' ? (
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        onClick={() => onNavigateTab('setup')}
                                        className="border-0 bg-transparent p-0 text-[13px] font-medium text-brand hover:underline"
                                    >
                                        {databaseStatusLabel}
                                    </Button>
                                ) : (
                                    <span>{databaseStatusLabel}</span>
                                )}
                            </dd>
                        </div>
                    </dl>
                </section>

                <hr aria-hidden="true" className="border-0 border-t border-border" />

                <section aria-label={t('inspector.section.workspace')}>
                    <h3 className="m-0 mb-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('inspector.section.workspace')}
                    </h3>
                    <dl className="m-0 space-y-2.5 text-[13px]">
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.outputFiles')}</dt>
                            <dd className="m-0 text-foreground tabular-nums">
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    onClick={() => onNavigateTab('files')}
                                    className="border-0 bg-transparent p-0 text-[13px] text-foreground hover:text-brand hover:underline"
                                >
                                    {fileCount === null
                                        ? '—'
                                        : t('inspector.filesCount').replace('{count}', String(fileCount))}
                                </Button>
                            </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <dt className="shrink-0 text-muted-foreground">{t('inspector.field.contextDocs')}</dt>
                            <dd className="m-0 text-foreground tabular-nums">
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    onClick={() => onNavigateTab('context')}
                                    className="border-0 bg-transparent p-0 text-[13px] text-foreground hover:text-brand hover:underline"
                                >
                                    {t('inspector.attachedCount').replace('{count}', String(attachedFiles.length))}
                                </Button>
                            </dd>
                        </div>
                    </dl>
                </section>
            </div>
        </div>
    );
};

interface ContextTabProps {
    knowledgeTarget: KnowledgeInspectorTarget | null;
    onSelectKnowledgeTarget?: (target: KnowledgeInspectorTarget | null) => void;
    onDirtyChange: (dirty: boolean, activeDocName: string) => void;
    guardAction: (proceed: () => void) => void;
}

const ContextTab: React.FC<ContextTabProps> = ({
    knowledgeTarget,
    onSelectKnowledgeTarget,
    onDirtyChange,
    guardAction,
}) => {
    const { t } = useLanguage();
    const { attachedFiles, toggleAttachedFile } = useSession();

    const [knowledgeFiles, setKnowledgeFiles] = useState<KnowledgeFile[]>([]);
    const [loadingList, setLoadingList] = useState(false);
    const [selectedFile, setSelectedFile] = useState<KnowledgeFile | null>(null);
    const [savedContent, setSavedContent] = useState('');
    const [draftContent, setDraftContent] = useState('');
    const [isEditing, setIsEditing] = useState(false);
    const [loadingDoc, setLoadingDoc] = useState(false);
    const [saving, setSaving] = useState(false);
    const appliedSeqRef = useRef<number | null>(null);
    const readSeqRef = useRef(0);

    const loadKnowledgeList = useCallback(async () => {
        setLoadingList(true);
        try {
            const runtimeFiles = await listKnowledgeViaRuntime();
            setKnowledgeFiles(
                runtimeFiles.map((f) => ({
                    name: f.path.split('/').pop() || f.path,
                    path: f.path,
                    size: f.size,
                    modified_at: typeof f.modifiedAt === 'number' && Number.isFinite(f.modifiedAt) ? new Date(f.modifiedAt).toISOString() : '',
                    type: 'file' as const,
                    ...(f.name ? { title: f.name } : {}),
                    ...(f.description ? { description: f.description } : {}),
                    ...(f.knowledgeId ? { knowledgeId: f.knowledgeId } : {}),
                    ...(f.readOnly ? { readOnly: true } : {}),
                    ...(f.hasContent === false ? { hasContent: false } : {}),
                })),
            );
        } catch (error) {
            console.error('Failed to load knowledge files:', error);
        } finally {
            setLoadingList(false);
        }
    }, []);

    useEffect(() => {
        void loadKnowledgeList();
        const handleUpdated = () => {
            void loadKnowledgeList();
        };
        window.addEventListener('knowledge_updated', handleUpdated);
        return () => window.removeEventListener('knowledge_updated', handleUpdated);
    }, [loadKnowledgeList]);

    const openDocument = useCallback(async (file: KnowledgeFile, options?: { initialEditing?: boolean }) => {
        const seq = ++readSeqRef.current;
        setSelectedFile(file);
        if (options?.initialEditing) {
            setSavedContent('');
            setDraftContent('');
            setIsEditing(true);
            setLoadingDoc(false);
            return;
        }
        setIsEditing(false);
        setLoadingDoc(true);
        try {
            const content = await readKnowledgeViaRuntime(file.path);
            if (readSeqRef.current !== seq) return;
            const resolved = typeof content === 'string' ? content : '';
            setSavedContent(resolved);
            setDraftContent(resolved);
        } catch (error) {
            if (readSeqRef.current !== seq) return;
            console.error('Failed to load knowledge file:', error);
            notify.error(t('editor.loadFailed'), { id: 'sidebar-error', duration: Infinity, closeButton: true });
            setSelectedFile(null);
            setSavedContent('');
            setDraftContent('');
        } finally {
            if (readSeqRef.current === seq) {
                setLoadingDoc(false);
            }
        }
    }, [t]);

    useEffect(() => {
        if (!knowledgeTarget) return;
        if (appliedSeqRef.current === knowledgeTarget.seq) return;
        appliedSeqRef.current = knowledgeTarget.seq;
        void openDocument(knowledgeTarget.file, { initialEditing: knowledgeTarget.initialEditing });
    }, [knowledgeTarget, openDocument]);

    const isDirty = isEditing && draftContent !== savedContent;
    const selectedLabel = selectedFile ? knowledgeLabel(selectedFile, t) : '';

    useEffect(() => {
        onDirtyChange(isDirty, selectedLabel);
    }, [isDirty, onDirtyChange, selectedLabel]);

    useEffect(() => () => {
        onDirtyChange(false, '');
    }, [onDirtyChange]);

    const handleSave = async () => {
        if (!selectedFile) return;
        setSaving(true);
        try {
            await saveKnowledgeViaRuntime(selectedFile.path, draftContent);
            setSavedContent(draftContent);
            setIsEditing(false);
            notify.success(t('common.knowledgeSaved').replace('{name}', knowledgeLabel(selectedFile, t)), {
                id: 'sidebar-notice',
                duration: 3000,
            });
            window.dispatchEvent(new CustomEvent('knowledge_updated'));
            void loadKnowledgeList();
        } catch (error) {
            console.error('Failed to save knowledge file:', error);
            notify.error(t('editor.saveFailed'), { id: 'sidebar-error', duration: Infinity, closeButton: true });
        } finally {
            setSaving(false);
        }
    };

    const handleBackToList = () => {
        guardAction(() => {
            setSelectedFile(null);
            setSavedContent('');
            setDraftContent('');
            setIsEditing(false);
            onSelectKnowledgeTarget?.(null);
        });
    };

    const handleSelectFromList = (file: KnowledgeFile) => {
        guardAction(() => {
            void openDocument(file);
        });
    };

    const isMarkdown = selectedFile?.name.toLowerCase().endsWith('.md');
    const parsedKnowledge = useMemo(() => parseKnowledgeFrontmatter(draftContent), [draftContent]);
    const knowledgeDescription = selectedFile?.description || parsedKnowledge.description;

    if (selectedFile) {
        return (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--frame-surface)]">
                <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border bg-[var(--frame-surface)] px-[22px] py-3">
                    <div className="min-w-0 flex-1">
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            onClick={handleBackToList}
                            className="mb-1.5 inline-flex items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-[11.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                        >
                            <ArrowLeft className="size-3" aria-hidden="true" />
                            <span>{t('inspector.context.backToList')}</span>
                        </Button>
                        <div className="flex items-center gap-1.5">
                            <FileText size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                            <h3 className="m-0 truncate text-[13px] font-semibold text-foreground" title={selectedLabel}>
                                {selectedLabel}
                            </h3>
                            {selectedFile.readOnly && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-paper px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    <Lock className="size-2.5" aria-hidden="true" />
                                    {t('inspector.context.readOnlyBadge')}
                                </span>
                            )}
                        </div>
                        {knowledgeDescription && (
                            <p className="m-0 mt-1 text-[11.5px] leading-snug text-muted-foreground">
                                {knowledgeDescription}
                            </p>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1 pt-5">
                        {isMarkdown && !isEditing && !selectedFile.readOnly && (
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className="inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-body transition-colors hover:bg-hover hover:text-foreground"
                                onClick={() => setIsEditing(true)}
                                title={t('editor.edit')}
                                aria-label={t('editor.edit')}
                            >
                                <Edit3 size={14} aria-hidden="true" />
                            </Button>
                        )}
                        {isEditing && (
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className="inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-body transition-colors hover:bg-success-soft hover:text-success"
                                onClick={() => void handleSave()}
                                disabled={saving}
                                title={t('editor.save')}
                                aria-label={t('editor.save')}
                            >
                                <Save size={14} aria-hidden="true" />
                            </Button>
                        )}
                    </div>
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    {loadingDoc ? (
                        <div className="flex items-center justify-center gap-2 px-[22px] py-10 text-xs text-muted-foreground">
                            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                            <span>{t('editor.loading')}</span>
                        </div>
                    ) : isMarkdown && !isEditing ? (
                        <div className="scrollable-area min-h-0 flex-1 px-[22px] py-4">
                            <div className={`leading-[1.7] text-foreground ${MARKDOWN_DOCUMENT}`}>
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsedKnowledge.body}</ReactMarkdown>
                            </div>
                        </div>
                    ) : !isEditing ? (
                        <div className="scrollable-area min-h-0 flex-1 px-[22px] py-4">
                            <pre className="m-0 font-mono text-[0.82rem] leading-relaxed break-words whitespace-pre-wrap text-foreground">
                                {draftContent}
                            </pre>
                        </div>
                    ) : (
                        <Textarea
                            aria-label={selectedLabel}
                            className="min-h-0 w-full flex-1 resize-none overflow-auto rounded-none border-0 bg-[var(--frame-surface)] px-[22px] py-4 font-mono text-[0.83rem] leading-relaxed text-foreground shadow-none focus-visible:border-transparent focus-visible:shadow-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                            value={draftContent}
                            onChange={(event) => setDraftContent(event.target.value)}
                        />
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="scrollable-area flex-1 bg-[var(--frame-surface)] px-[22px] py-5">
            <div className="space-y-5">
                <section aria-label={t('inspector.context.attachedFiles')}>
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                        <h3 className="m-0 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                            {t('inspector.context.attachedFiles')}
                        </h3>
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {attachedFiles.length}
                        </span>
                    </div>
                    {attachedFiles.length === 0 ? (
                        <p className="m-0 text-[12.5px] text-muted-foreground">
                            {t('inspector.context.noAttachedFiles')}
                        </p>
                    ) : (
                        <ul className="m-0 list-none space-y-1.5 p-0">
                            {attachedFiles.map((filePath) => {
                                const fileName = getFileName(filePath);
                                return (
                                    <li
                                        key={filePath}
                                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-paper/60 px-3 py-2"
                                    >
                                        <div className="flex min-w-0 items-center gap-2">
                                            <FileIcon filename={fileName} size={14} />
                                            <span className="truncate text-[12.5px] font-medium text-foreground" title={filePath}>
                                                {fileName}
                                            </span>
                                        </div>
                                        <Button
                                            type="button"
                                            variant="unstyled"
                                            size="none"
                                            onClick={() => toggleAttachedFile(filePath)}
                                            className="inline-flex shrink-0 items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand-soft"
                                        >
                                            <Paperclip className="size-3" aria-hidden="true" />
                                            <span>{t('files.detach')}</span>
                                        </Button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>

                <hr aria-hidden="true" className="border-0 border-t border-border" />

                <section aria-label={t('inspector.context.knowledgeDocs')}>
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                        <h3 className="m-0 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                            {t('inspector.context.knowledgeDocs')}
                        </h3>
                        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {knowledgeFiles.length}
                        </span>
                    </div>
                    {loadingList && knowledgeFiles.length === 0 ? (
                        <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                            <span>{t('common.loading')}</span>
                        </div>
                    ) : knowledgeFiles.length === 0 ? (
                        <p className="m-0 text-[12.5px] text-muted-foreground">
                            {t('inspector.context.noKnowledgeDocs')}
                        </p>
                    ) : (
                        <ul className="m-0 list-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-card p-0">
                            {knowledgeFiles.map((file) => {
                                const label = file.knowledgeId ? (file.title ?? file.name) : file.name;
                                return (
                                    <li key={file.path}>
                                        <Button
                                            type="button"
                                            variant="unstyled"
                                            size="none"
                                            onClick={() => handleSelectFromList(file)}
                                            className="flex w-full items-start justify-between gap-2 border-0 bg-transparent px-3 py-2.5 text-left transition-colors hover:bg-hover/60 focus-visible:-outline-offset-2"
                                        >
                                            <div className="flex min-w-0 items-start gap-2">
                                                <FileText size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                                <div className="min-w-0">
                                                    <div className="truncate text-[12.5px] font-medium text-foreground">{label}</div>
                                                    {file.description && (
                                                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                                            {file.description}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                            {file.readOnly && (
                                                <span className="shrink-0 rounded-full border border-border bg-paper px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                                    {t('inspector.context.readOnlyBadge')}
                                                </span>
                                            )}
                                        </Button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            </div>
        </div>
    );
};

const WorkspaceInspector: React.FC<WorkspaceInspectorProps> = ({
    activeTab,
    onTabChange,
    onClose,
    tools,
    toolFocusTarget,
    setupStep,
    onSetupStepChange,
    knowledgeTarget,
    onSelectKnowledgeTarget,
    closeGuardRef,
}) => {
    const { t } = useLanguage();
    const { currentSession, attachedFiles } = useSession();
    const sessionId = currentSession?.id ?? '';

    const [fileCount, setFileCount] = useState<number | null>(null);
    const [unsavedDialogOpen, setUnsavedDialogOpen] = useState(false);
    const [unsavedDocName, setUnsavedDocName] = useState('');
    const contextDirtyRef = useRef(false);
    const contextDocNameRef = useRef('');
    const pendingActionRef = useRef<(() => void) | null>(null);

    const handleDirtyChange = useCallback((dirty: boolean, docName: string) => {
        contextDirtyRef.current = dirty;
        contextDocNameRef.current = docName;
    }, []);

    const guardAction = useCallback((proceed: () => void) => {
        if (!contextDirtyRef.current) {
            proceed();
            return;
        }
        pendingActionRef.current = proceed;
        setUnsavedDocName(contextDocNameRef.current);
        setUnsavedDialogOpen(true);
    }, []);

    useEffect(() => {
        if (!closeGuardRef) return;
        closeGuardRef.current = guardAction;
        return () => {
            if (closeGuardRef.current === guardAction) {
                closeGuardRef.current = null;
            }
        };
    }, [closeGuardRef, guardAction]);

    const handleConfirmDiscard = () => {
        const nextAction = pendingActionRef.current;
        pendingActionRef.current = null;
        contextDirtyRef.current = false;
        setUnsavedDialogOpen(false);
        nextAction?.();
    };

    const handleCancelDiscard = () => {
        pendingActionRef.current = null;
        setUnsavedDialogOpen(false);
    };

    // Keep workspace file count fresh for the Overview tab and Files badge.
    useEffect(() => {
        if (!sessionId) {
            setFileCount(0);
            return;
        }
        let cancelled = false;
        const refreshCount = async () => {
            try {
                const items = await listWorkspaceFilesViaRuntime(sessionId);
                if (!cancelled) setFileCount(items.length);
            } catch {
                if (!cancelled) setFileCount(null);
            }
        };
        void refreshCount();
        const handleUpdated = () => {
            void refreshCount();
        };
        window.addEventListener('workspace_updated', handleUpdated);
        return () => {
            cancelled = true;
            window.removeEventListener('workspace_updated', handleUpdated);
        };
    }, [sessionId]);

    const headerBadgeCount: number | null = activeTab === 'trace'
        ? tools.length
        : activeTab === 'files'
            ? fileCount
            : activeTab === 'context' && attachedFiles.length > 0
                ? attachedFiles.length
                : null;

    const handleTabSelect = useCallback((nextValue: string) => {
        const nextTab = nextValue as WorkspaceInspectorTab;
        if (nextTab === activeTab) return;
        guardAction(() => {
            onTabChange(nextTab);
        });
    }, [activeTab, guardAction, onTabChange]);

    const handleCloseClick = useCallback(() => {
        guardAction(onClose);
    }, [guardAction, onClose]);

    return (
        <aside
            aria-label={t('inspector.title')}
            className={cn(
                'relative m-0 flex max-w-none min-w-[300px] flex-auto flex-col overflow-hidden border-0 border-l border-border bg-[var(--frame-surface)]',
                'max-[1119px]:absolute max-[1119px]:inset-y-0 max-[1119px]:right-0 max-[1119px]:z-drawer max-[1119px]:w-[min(var(--tool-panel-width),calc(100%-12px))] max-[1119px]:min-w-0 max-[1119px]:shadow-drawer-right max-[720px]:w-full max-[720px]:border-l-0',
            )}
        >
            {/* Unified h-14 Header */}
            <header className="box-border flex h-14 min-h-14 shrink-0 items-center justify-between border-b border-border bg-[var(--frame-surface)] pr-3.5 pl-[22px]">
                <div className="flex min-w-0 items-center gap-2.5">
                    <h2 className="m-0 truncate text-[0.94rem] font-bold tracking-[-0.01em] text-foreground">
                        {t('inspector.title')}
                    </h2>
                    {headerBadgeCount !== null && (
                        <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-warm-tint px-2 font-[family-name:var(--font-code)] text-[0.76rem] font-medium text-muted-foreground tabular-nums">
                            {headerBadgeCount}
                        </span>
                    )}
                </div>
                <Button
                    type="button"
                    variant="unstyled"
                    size="none"
                    className="inline-flex size-8 min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground transition-[background-color,color,transform] hover:bg-hover hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100"
                    onClick={handleCloseClick}
                    aria-label={t('common.close')}
                    title={t('common.close')}
                >
                    <X className="size-4" aria-hidden="true" />
                </Button>
            </header>

            {/* Horizontal Underline Tab Strip */}
            <Tabs
                value={activeTab}
                onValueChange={handleTabSelect}
                className="flex min-h-0 flex-1 flex-col gap-0"
            >
                <div className="shrink-0 border-b border-border bg-[var(--frame-surface)] px-[22px]">
                    <TabsList
                        variant="line"
                        aria-label={t('inspector.tabsLabel')}
                        className="h-auto w-full justify-start gap-5 overflow-x-auto rounded-none p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                        {INSPECTOR_TABS.map((tab) => (
                            <TabsTrigger
                                key={tab.id}
                                value={tab.id}
                                className="h-auto flex-none rounded-none border-0 px-0 py-2.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground data-active:font-semibold data-active:text-foreground group-data-horizontal/tabs:after:bottom-0 group-data-horizontal/tabs:after:h-0.5"
                            >
                                {t(tab.labelKey)}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </div>

                <TabsContent value="overview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <ErrorBoundary level="panel" resetKeys={['overview', sessionId]}>
                        <OverviewTab
                            fileCount={fileCount}
                            onNavigateTab={(tab) => handleTabSelect(tab)}
                        />
                    </ErrorBoundary>
                </TabsContent>

                <TabsContent value="trace" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <ErrorBoundary level="panel" resetKeys={['trace', toolFocusTarget?.seq, tools.length]}>
                        <ToolPanel
                            embedded
                            tools={tools}
                            focusTarget={toolFocusTarget}
                            onClose={handleCloseClick}
                        />
                    </ErrorBoundary>
                </TabsContent>

                <TabsContent value="files" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <ErrorBoundary level="panel" resetKeys={['files', sessionId]}>
                        <WorkspaceFilesDrawer
                            embedded
                            onClose={handleCloseClick}
                            onFileCountChange={setFileCount}
                        />
                    </ErrorBoundary>
                </TabsContent>

                <TabsContent value="context" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <ErrorBoundary level="panel" resetKeys={['context', knowledgeTarget?.seq]}>
                        <ContextTab
                            knowledgeTarget={knowledgeTarget}
                            onSelectKnowledgeTarget={onSelectKnowledgeTarget}
                            onDirtyChange={handleDirtyChange}
                            guardAction={guardAction}
                        />
                    </ErrorBoundary>
                </TabsContent>

                <TabsContent value="setup" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <ErrorBoundary level="panel" resetKeys={['setup', setupStep]}>
                        <QuickSetupDrawer
                            embedded
                            step={setupStep}
                            onStepChange={onSetupStepChange}
                            onClose={handleCloseClick}
                        />
                    </ErrorBoundary>
                </TabsContent>
            </Tabs>

            {/* Unsaved changes confirmation dialog */}
            <Dialog open={unsavedDialogOpen} onOpenChange={(open) => { if (!open) handleCancelDiscard(); }}>
                <DialogContent className="z-modal sm:max-w-[400px]" overlayClassName="z-modal bg-overlay">
                    <DialogHeader>
                        <DialogTitle>{t('inspector.context.unsavedTitle')}</DialogTitle>
                        <DialogDescription>
                            {t('inspector.context.unsavedDesc').replace('{name}', unsavedDocName)}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={handleCancelDiscard}>
                            {t('inspector.context.keepEditing')}
                        </Button>
                        <Button type="button" variant="destructive" onClick={handleConfirmDiscard}>
                            {t('inspector.context.discard')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </aside>
    );
};

export default WorkspaceInspector;
