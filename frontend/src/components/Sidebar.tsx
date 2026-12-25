import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MARKDOWN_DOCUMENT } from './markdown-styles';
import {
    Bot,
    Check,
    Database,
    Edit3,
    FilePen,
    FileText,
    FileUp,
    Folder,
    Languages,
    LibraryBig,
    ListChecks,
    LogOut,
    MessageSquare,
    PanelLeft,
    Plus,
    Save,
    Search,
    Settings,
    SlidersVertical,
    Trash2,
    User,
    X,
} from 'lucide-react';
import { toast as notify } from 'sonner';
import { BrandWordmark } from './Brand';
import { NAV_EXPANDED, NAV_ITEM, TreeAction, TreeGroup, TreeNote, TreeRow } from './SidebarTree';
import { cn } from '@/lib/utils';
import {
    type KnowledgeFile,
} from '../api/client';
import { listKnowledgeViaRuntime, readKnowledgeViaRuntime, saveKnowledgeViaRuntime } from '../api/runtime-client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useSession } from '../hooks/useSession';
import { formatTemplate, useLanguage } from '../context/LanguageContext';
import { useAuth } from '../hooks/useAuth';
import { formatRelativeTime } from '../utils/relative-time';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CHAT_VIEW, type WorkspaceView } from './workspace-view';
import type { SettingsSection } from './SettingsPanel';

interface SidebarProps {
    /** The page the main pane shows; sidebar rows that open it render active. */
    activeView: WorkspaceView;
    onNavigate: (view: WorkspaceView) => void;
    /** Collapsed to an icon rail: labels and section contents hide, icons stay. */
    collapsed?: boolean;
    /** Expanded (true) or collapsed to the icon rail (false). */
    pinned?: boolean;
    onExpand?: () => void;
    onTogglePinned?: () => void;
    onCloseMobile?: () => void;
    /** Routes knowledge document open/create actions to WorkspaceInspector's Context tab. */
    onOpenKnowledge?: (file: KnowledgeFile, options?: { isNew?: boolean }) => void;
    /** Path of the knowledge document currently active in WorkspaceInspector's Context tab. */
    activeKnowledgePath?: string | null;
}

const SETTINGS_SECTIONS: { id: SettingsSection; icon: React.FC<{ size?: number }> }[] = [
    { id: 'model', icon: Bot },
    { id: 'database', icon: Database },
    { id: 'channels', icon: MessageSquare },
    { id: 'advanced', icon: SlidersVertical },
];

interface KnowledgeFileNode {
    item: KnowledgeFile;
    children: KnowledgeFileNode[];
    level: number;
}

/** A knowledge document is named by its catalog name and knowledgeId, as the prompts name it. */
const knowledgeLabel = (file: KnowledgeFile, t: (key: string) => string): string => (
    file.knowledgeId
        ? formatTemplate(t('common.knowledgeLabel'), { title: file.title ?? file.name, id: file.knowledgeId })
        : file.name
);

/** Strips leading YAML frontmatter from a knowledge Markdown file and extracts its description. */
export function parseKnowledgeFrontmatter(content: string): { description?: string; body: string } {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n*/);
    if (!match) {
        return { body: content };
    }
    const descMatch = match[1].match(/^description:\s*(.+)$/m);
    const rawDescription = descMatch?.[1]?.trim();
    const description = rawDescription
        ? rawDescription.replace(/^(['"])(.*)\1$/, '$2').trim() || undefined
        : undefined;
    return {
        ...(description ? { description } : {}),
        body: content.slice(match[0].length),
    };
}

/** Compact icon-only button used in the bottom utility bar. */
const UTILITY_ICON_BTN = 'inline-flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand pointer-fine:hover:bg-[var(--tree-row-hover)] pointer-fine:hover:text-foreground';

function countKnowledgeFiles(nodes: KnowledgeFileNode[]): number {
    return nodes.reduce((total, node) => (
        total + (node.item.type === 'directory' ? countKnowledgeFiles(node.children) : 1)
    ), 0);
}

function filterKnowledgeNodes(nodes: KnowledgeFileNode[], query: string): KnowledgeFileNode[] {
    if (!query) return nodes;
    const result: KnowledgeFileNode[] = [];
    for (const node of nodes) {
        const { item, children } = node;
        const selfMatches = (
            (item.title ?? '').toLowerCase().includes(query)
            || item.name.toLowerCase().includes(query)
            || item.path.toLowerCase().includes(query)
        );
        if (item.type === 'directory') {
            if (selfMatches) {
                result.push(node);
            } else {
                const matchedChildren = filterKnowledgeNodes(children, query);
                if (matchedChildren.length > 0) {
                    result.push({ ...node, children: matchedChildren });
                }
            }
        } else if (selfMatches) {
            result.push(node);
        }
    }
    return result;
}

const Sidebar: React.FC<SidebarProps> = ({ activeView, onNavigate, collapsed = false, pinned = true, onExpand, onTogglePinned, onCloseMobile, onOpenKnowledge, activeKnowledgePath = null }) => {
    const {
        tasks,
        sessions,
        currentTask,
        currentSession,
        createTask,
        createSession,
        switchTask,
        switchSession,
        deleteTask,
        deleteSession,
        updateTaskName,
        updateSessionName,
    } = useSession();
    const { t, toggleLanguage } = useLanguage();
    const { user, logout } = useAuth();
    const displayName = user?.display_name || user?.username || 'User';
    const profileLabel = formatTemplate(t('sidebar.profile'), { name: displayName });

    const [searchQuery, setSearchQuery] = useState('');
    const [expandedTaskIds, setExpandedTaskIds] = useState<Set<string>>(() => new Set());
    const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
    const [editTaskName, setEditTaskName] = useState('');
    const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
    const [editSessionName, setEditSessionName] = useState('');
    const [newKnowledgeDialogOpen, setNewKnowledgeDialogOpen] = useState(false);
    const [newKnowledgePath, setNewKnowledgePath] = useState('doc/');
    const [pendingDelete, setPendingDelete] = useState<{ kind: 'task' | 'session'; id: string; name: string } | null>(null);
    const [knowledgeExpanded, setKnowledgeExpanded] = useState(false);
    const [knowledgeFiles, setKnowledgeFiles] = useState<KnowledgeFile[]>([]);
    const [loadingKnowledge, setLoadingKnowledge] = useState(false);
    const [knowledgeExpandedPaths, setKnowledgeExpandedPaths] = useState<Set<string>>(new Set(['doc']));
    const [editorOpen, setEditorOpen] = useState(false);
    const [selectedFile, setSelectedFile] = useState<KnowledgeFile | null>(null);
    const [fileContent, setFileContent] = useState('');
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const knowledgeImportInputRef = useRef<HTMLInputElement>(null);
    const knowledgeLoadedRef = useRef(false);

    const trimmedQuery = searchQuery.trim().toLowerCase();
    const isSearching = trimmedQuery.length > 0;
    const safeTasks = useMemo(() => tasks ?? [], [tasks]);
    const safeSessions = useMemo(() => sessions ?? [], [sessions]);

    // Successes fade on their own; an error stays until it is dismissed. Each kind has one toast,
    // which a newer one replaces, as the sidebar's own toast did.
    const showToast = useCallback((text: string, type: 'success' | 'error' = 'success') => {
        if (type === 'error') notify.error(text, { id: 'sidebar-error', duration: Infinity, closeButton: true });
        else notify.success(text, { id: 'sidebar-notice', duration: 3000 });
    }, []);

    const loadKnowledgeFiles = useCallback(async () => {
        setLoadingKnowledge(true);
        try {
            const runtimeFiles = await listKnowledgeViaRuntime();
            const response = { files: runtimeFiles.map((f) => ({
                name: f.path.split('/').pop() || f.path,
                path: f.path,
                size: f.size,
                modified_at: new Date(f.modifiedAt).toISOString(),
                type: 'file' as const,
                ...(f.name ? { title: f.name } : {}),
                ...(f.description ? { description: f.description } : {}),
                ...(f.knowledgeId ? { knowledgeId: f.knowledgeId } : {}),
                ...(f.readOnly ? { readOnly: true } : {}),
                ...(f.hasContent === false ? { hasContent: false } : {}),
            })) };
            knowledgeLoadedRef.current = true;
            setKnowledgeFiles(response.files);
        } catch {
            showToast(t('knowledge.loadFailed'), 'error');
        } finally {
            setLoadingKnowledge(false);
        }
    }, [showToast, t]);

    useEffect(() => {
        if (knowledgeExpanded || (isSearching && !knowledgeLoadedRef.current)) {
            void loadKnowledgeFiles();
        }
    }, [isSearching, knowledgeExpanded, loadKnowledgeFiles]);

    useEffect(() => {
        const handleUpdated = () => {
            if (knowledgeExpanded || isSearching) {
                void loadKnowledgeFiles();
            } else {
                knowledgeLoadedRef.current = false;
            }
        };
        window.addEventListener('knowledge_updated', handleUpdated);
        return () => window.removeEventListener('knowledge_updated', handleUpdated);
    }, [isSearching, knowledgeExpanded, loadKnowledgeFiles]);

    useEffect(() => {
        if (!currentTask?.id) return;
        setExpandedTaskIds((prev) => (prev.has(currentTask.id) ? prev : new Set(prev).add(currentTask.id)));
    }, [currentTask?.id]);

    const handleCreateTask = () => {
        void createTask().then((created) => {
            if (!created) return;
            onNavigate(CHAT_VIEW);
            onCloseMobile?.();
            showToast(t('task.created'));
        });
    };

    const isSettingsView = (section: SettingsSection) => activeView.kind === 'settings' && activeView.section === section;

    const toggleTask = (taskId: string) => {
        setExpandedTaskIds((prev) => {
            const next = new Set(prev);
            if (next.has(taskId)) next.delete(taskId);
            else next.add(taskId);
            return next;
        });
    };

    const commitTaskName = (taskId: string, singleSessionId?: string) => {
        updateTaskName(taskId, editTaskName);
        if (singleSessionId) {
            updateSessionName(singleSessionId, editTaskName);
        }
        setEditingTaskId(null);
    };

    const commitSessionName = (sessionId: string) => {
        updateSessionName(sessionId, editSessionName);
        setEditingSessionId(null);
    };

    const openKnowledgeFile = async (file: KnowledgeFile) => {
        if (file.type === 'directory') return;
        if (onOpenKnowledge) {
            onOpenKnowledge(file);
            onCloseMobile?.();
            return;
        }
        setSelectedFile(file);
        setIsEditing(false);
        try {
            const response = await readKnowledgeViaRuntime(file.path);
            setFileContent(response);
            setEditorOpen(true);
            onCloseMobile?.();
        } catch (error) {
            console.error('Failed to load knowledge file:', error);
            showToast(t('editor.loadFailed'), 'error');
        }
    };

    const handleNewKnowledgeFile = () => {
        setNewKnowledgePath('doc/');
        setNewKnowledgeDialogOpen(true);
    };

    const confirmNewKnowledgeFile = (event: React.FormEvent) => {
        event.preventDefault();
        const normalized = newKnowledgePath.trim().replace(/^\/+/, '');
        if (!normalized || normalized.endsWith('/')) return;
        const fileName = /\.(md|markdown|txt)$/i.test(normalized) ? normalized : `${normalized}.md`;
        const nextFile: KnowledgeFile = {
            name: fileName.split('/').pop() || fileName,
            path: fileName,
            size: 0,
            modified_at: new Date().toISOString(),
            type: 'file',
        };
        setNewKnowledgeDialogOpen(false);
        if (onOpenKnowledge) {
            onOpenKnowledge(nextFile, { isNew: true });
            onCloseMobile?.();
            return;
        }
        setSelectedFile(nextFile);
        setFileContent('');
        setIsEditing(true);
        setEditorOpen(true);
        onCloseMobile?.();
    };

    const handleImportKnowledge = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (files.length === 0) return;
        let imported = 0;
        for (const file of files) {
            try {
                const content = await file.text();
                await saveKnowledgeViaRuntime(`doc/${file.name}`, content);
                imported += 1;
            } catch (error) {
                console.error('Failed to import knowledge file:', error);
            }
        }
        if (imported > 0) {
            await loadKnowledgeFiles();
            showToast(`${t('common.knowledgeImported')} ${imported}`);
        } else {
            showToast(t('editor.saveFailed'), 'error');
        }
    };

    const handleSave = async () => {
        if (!selectedFile) return;
        setSaving(true);
        try {
            await saveKnowledgeViaRuntime(selectedFile.path, fileContent);
            showToast(t('common.knowledgeSaved').replace('{name}', knowledgeLabel(selectedFile, t)));
            setIsEditing(false);
        } catch (error) {
            console.error('Failed to save knowledge file:', error);
            showToast(t('editor.saveFailed'), 'error');
        } finally {
            setSaving(false);
        }
    };

    // Closing keeps the file on screen until the dialog's exit animation ends; resetEditor then clears it.
    const closeEditor = () => {
        setEditorOpen(false);
    };

    const resetEditor = () => {
        setSelectedFile(null);
        setFileContent('');
        setIsEditing(false);
    };

    const toggleKnowledgePath = (path: string) => {
        setKnowledgeExpandedPaths((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    };

    const knowledgeFileTree = useMemo<KnowledgeFileNode[]>(() => {
        const pathMap = new Map<string, KnowledgeFileNode>();
        knowledgeFiles.forEach((file) => {
            const parts = file.path.split('/');
            let currentPath = '';
            parts.forEach((part, index) => {
                currentPath = index === 0 ? part : `${currentPath}/${part}`;
                if (!pathMap.has(currentPath)) {
                    const isLast = index === parts.length - 1;
                    pathMap.set(currentPath, {
                        item: isLast ? file : {
                            name: part,
                            path: currentPath,
                            size: 0,
                            modified_at: '',
                            type: 'directory' as const,
                        },
                        children: [],
                        level: index,
                    });
                }
            });
        });

        const roots: KnowledgeFileNode[] = [];
        pathMap.forEach((node, path) => {
            const splitAt = path.lastIndexOf('/');
            const parent = splitAt >= 0 ? pathMap.get(path.slice(0, splitAt)) : undefined;
            if (parent) parent.children.push(node);
            else roots.push(node);
        });

        // Collapse the single-root doc/ folder when all knowledge files share that prefix.
        if (roots.length === 1 && roots[0].item.type === 'directory' && roots[0].item.name === 'doc') {
            const adjustLevels = (nodes: KnowledgeFileNode[], delta: number): KnowledgeFileNode[] =>
                nodes.map((node) => ({
                    ...node,
                    level: Math.max(0, node.level + delta),
                    children: adjustLevels(node.children, delta),
                }));
            return adjustLevels(roots[0].children, -1);
        }

        return roots;
    }, [knowledgeFiles]);

    const filteredKnowledgeTree = useMemo(
        () => filterKnowledgeNodes(knowledgeFileTree, trimmedQuery),
        [knowledgeFileTree, trimmedQuery],
    );

    const filteredTaskEntries = useMemo(() => {
        return safeTasks.flatMap((task) => {
            const allSessions = safeSessions.filter((session) => session.taskId === task.id);
            if (!isSearching) {
                return [{ task, allSessions, visibleSessions: allSessions, forceExpanded: false }];
            }
            if (allSessions.length === 1) {
                const singleSession = allSessions[0];
                const flatLabel = singleSession.name || task.name;
                const matches = (
                    flatLabel.toLowerCase().includes(trimmedQuery)
                    || task.name.toLowerCase().includes(trimmedQuery)
                    || singleSession.name.toLowerCase().includes(trimmedQuery)
                );
                return matches ? [{ task, allSessions, visibleSessions: allSessions, forceExpanded: false }] : [];
            }
            const taskMatches = task.name.toLowerCase().includes(trimmedQuery);
            const matchingSessions = allSessions.filter((session) => session.name.toLowerCase().includes(trimmedQuery));
            if (taskMatches) {
                return [{ task, allSessions, visibleSessions: allSessions, forceExpanded: allSessions.length > 0 }];
            }
            if (matchingSessions.length > 0) {
                return [{ task, allSessions, visibleSessions: matchingSessions, forceExpanded: true }];
            }
            return [];
        });
    }, [isSearching, safeSessions, safeTasks, trimmedQuery]);

    const effectiveKnowledgeExpanded = knowledgeExpanded || (isSearching && filteredKnowledgeTree.length > 0);
    const knowledgeMetaCount = isSearching
        ? countKnowledgeFiles(filteredKnowledgeTree)
        : knowledgeFiles.length;

    const renderKnowledgeNode = (node: KnowledgeFileNode): React.ReactNode => {
        const { item, children, level } = node;
        const isDirectory = item.type === 'directory';
        const hasChildren = isDirectory || children.length > 0;
        const expanded = isSearching ? true : knowledgeExpandedPaths.has(item.path);
        const childCount = isDirectory ? countKnowledgeFiles(children) : 0;
        return (
            <React.Fragment key={item.path}>
                <TreeRow
                    depth={level + 1}
                    icon={isDirectory ? <Folder size={15} /> : <FileText size={15} />}
                    label={item.knowledgeId ? (item.title ?? item.name) : item.name}
                    meta={isDirectory && childCount > 0 ? String(childCount) : undefined}
                    title={isDirectory ? item.path : [knowledgeLabel(item, t), item.description, item.path, item.readOnly ? t('common.knowledgeBuiltinHint') : item.hasContent === false ? t('common.knowledgePlaceholderHint') : ''].filter(Boolean).join('\n')}
                    expanded={hasChildren ? expanded : undefined}
                    active={!isDirectory && (onOpenKnowledge ? activeKnowledgePath === item.path : editorOpen && selectedFile?.path === item.path)}
                    onSelect={() => hasChildren ? toggleKnowledgePath(item.path) : void openKnowledgeFile(item)}
                />
                {expanded && children.length > 0 && (
                    <TreeGroup depth={level + 1}>{children.map(renderKnowledgeNode)}</TreeGroup>
                )}
            </React.Fragment>
        );
    };

    const isMarkdown = selectedFile?.name.toLowerCase().endsWith('.md');
    const parsedKnowledge = useMemo(() => parseKnowledgeFrontmatter(fileContent), [fileContent]);
    const knowledgeDescription = selectedFile?.description || parsedKnowledge.description;

    return (
        <>
            <nav
                id="workspace-sidebar"
                data-rail={collapsed ? 'true' : undefined}
                className="group/sidebar relative m-0 flex h-full w-full max-w-none min-w-0 shrink-0 flex-col justify-between overflow-hidden rounded-none border-0 bg-transparent p-0 pb-2.5 shadow-none"
                aria-label={t('sidebar.navigation')}
            >
                {collapsed ? (
                    <div className="flex h-14 flex-none items-center justify-center border-b border-border px-2">
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="inline-flex size-9 flex-none cursor-pointer items-center justify-center rounded-full border border-input bg-background text-foreground shadow-sm transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-95"
                            title={t('sidebar.newTask')}
                            aria-label={t('sidebar.newTask')}
                            onClick={handleCreateTask}
                        >
                            <Plus size={16} aria-hidden="true" />
                        </Button>
                    </div>
                ) : (
                    <div className="flex-none space-y-2.5 border-b border-border px-3.5 pt-3.5 pb-3">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                            <div className="flex items-center text-xl leading-none font-bold tracking-[-0.04em] text-foreground max-[720px]:text-base max-[480px]:text-ui-md [&_.brand-wordmark]:h-[20px]">
                                <BrandWordmark title="yourdb" />
                            </div>
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-input bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-95"
                                title={t('sidebar.newTask')}
                                aria-label={t('sidebar.newTask')}
                                onClick={handleCreateTask}
                            >
                                <Plus size={13} aria-hidden="true" />
                                <span>{t('sidebar.new')}</span>
                            </Button>
                        </div>
                        <div className="relative">
                            <div className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 transition-colors hover:bg-hover focus-within:bg-background focus-within:ring-1 focus-within:ring-border-strong">
                                <Search size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                                <Input
                                    type="search"
                                    value={searchQuery}
                                    onChange={(event) => setSearchQuery(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Escape' && searchQuery) {
                                            event.stopPropagation();
                                            setSearchQuery('');
                                        }
                                    }}
                                    placeholder={t('sidebar.searchPlaceholder')}
                                    aria-label={t('sidebar.searchPlaceholder')}
                                    className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 text-xs text-foreground shadow-none placeholder:text-muted-foreground focus-visible:border-0 focus-visible:shadow-none focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
                                />
                                {searchQuery && (
                                    <Button
                                        type="button"
                                        variant="unstyled"
                                        size="none"
                                        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                                        onClick={() => setSearchQuery('')}
                                        title={t('sidebar.clearSearch')}
                                        aria-label={t('sidebar.clearSearch')}
                                    >
                                        <X size={12} aria-hidden="true" />
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                <div className={cn('scrollable-area min-h-0 flex-1 py-2.5', collapsed ? 'px-2.5' : 'px-2.5')}>
                    {collapsed ? (
                        <div className="flex flex-col items-center gap-1.5">
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className={cn(NAV_ITEM, activeView.kind === 'chat' && NAV_EXPANDED)}
                                title={t('sidebar.workspace')}
                                aria-label={t('sidebar.workspace')}
                                onClick={() => onExpand?.()}
                            >
                                <ListChecks className="shrink-0" size={18} aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className={cn(NAV_ITEM, knowledgeExpanded && NAV_EXPANDED)}
                                title={t('sidebar.knowledge')}
                                aria-label={t('sidebar.knowledge')}
                                onClick={() => {
                                    onExpand?.();
                                    setKnowledgeExpanded(true);
                                }}
                            >
                                <LibraryBig className="shrink-0" size={18} aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                variant="unstyled"
                                size="none"
                                className={cn(NAV_ITEM, activeView.kind === 'settings' && NAV_EXPANDED)}
                                title={t('sidebar.global')}
                                aria-label={t('sidebar.global')}
                                onClick={() => onExpand?.()}
                            >
                                <Settings className="shrink-0" size={18} aria-hidden="true" />
                            </Button>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <section aria-label={t('sidebar.workspace')}>
                                <div className="mb-1 px-2 text-2xs font-medium text-muted-foreground">
                                    {t('sidebar.workspace')}
                                </div>
                                <div className="space-y-0.5">
                                    {isSearching && filteredTaskEntries.length === 0 ? (
                                        <TreeNote depth={0} role="status">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="min-w-0 truncate">{t('sidebar.searchEmpty')}</span>
                                                <Button
                                                    type="button"
                                                    variant="unstyled"
                                                    size="none"
                                                    className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-xs font-medium text-brand underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                                                    onClick={() => setSearchQuery('')}
                                                >
                                                    {t('sidebar.clearSearch')}
                                                </Button>
                                            </div>
                                        </TreeNote>
                                    ) : (
                                        filteredTaskEntries.map(({ task, allSessions, visibleSessions, forceExpanded }) => {
                                            const expanded = forceExpanded || expandedTaskIds.has(task.id);
                                            const editing = editingTaskId === task.id;

                                            // Flatten single-session tasks into a single conversation row.
                                            if (allSessions.length === 1) {
                                                const singleSession = allSessions[0];
                                                const flatLabel = singleSession.name || task.name;
                                                const rowMeta = formatRelativeTime(
                                                    singleSession.updatedAt ?? singleSession.createdAt ?? task.updatedAt ?? task.createdAt,
                                                    t,
                                                ) || undefined;
                                                return (
                                                    <TreeRow
                                                        key={task.id}
                                                        depth={0}
                                                        icon={<MessageSquare size={15} />}
                                                        label={flatLabel}
                                                        title={flatLabel}
                                                        meta={rowMeta}
                                                        active={activeView.kind === 'chat' && currentSession?.id === singleSession.id}
                                                        onSelect={() => {
                                                            switchSession(singleSession.id);
                                                            onNavigate(CHAT_VIEW);
                                                            onCloseMobile?.();
                                                        }}
                                                        editor={editing ? (
                                                            <Input
                                                                className="mr-[30px] h-6 min-w-0 flex-auto rounded-md border border-border bg-[var(--frame-surface)] px-1.5 py-0 text-ui-sm text-foreground shadow-none outline-none focus-visible:border-brand/45 focus-visible:ring-0"
                                                                value={editTaskName}
                                                                onChange={(event) => setEditTaskName(event.target.value)}
                                                                onKeyDown={(event) => {
                                                                    if (event.key === 'Enter') commitTaskName(task.id, singleSession.id);
                                                                    if (event.key === 'Escape') setEditingTaskId(null);
                                                                }}
                                                                onBlur={() => commitTaskName(task.id, singleSession.id)}
                                                                autoFocus
                                                                aria-label={flatLabel}
                                                            />
                                                        ) : undefined}
                                                        actions={editing ? (
                                                            <TreeAction label={t('common.save')} onClick={() => commitTaskName(task.id, singleSession.id)} preventBlur>
                                                                <Check size={14} aria-hidden="true" />
                                                            </TreeAction>
                                                        ) : (
                                                            <>
                                                                <TreeAction label={t('session.create')} onClick={() => {
                                                                    setExpandedTaskIds((prev) => new Set(prev).add(task.id));
                                                                    createSession(task.id);
                                                                    onNavigate(CHAT_VIEW);
                                                                    onCloseMobile?.();
                                                                }}>
                                                                    <Plus size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                                <TreeAction label={t('common.edit')} onClick={() => { setEditTaskName(flatLabel); setEditingTaskId(task.id); }}>
                                                                    <Edit3 size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                                <TreeAction label={t('common.delete')} tone="danger" onClick={() => setPendingDelete({ kind: 'task', id: task.id, name: flatLabel })}>
                                                                    <Trash2 size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                            </>
                                                        )}
                                                    />
                                                );
                                            }

                                            const folderMeta = allSessions.length > 0
                                                ? String(allSessions.length)
                                                : (formatRelativeTime(task.updatedAt || task.createdAt, t) || undefined);

                                            return (
                                                <React.Fragment key={task.id}>
                                                    <TreeRow
                                                        depth={0}
                                                        icon={<Folder size={15} />}
                                                        label={task.name}
                                                        title={task.name}
                                                        meta={folderMeta}
                                                        expanded={expanded}
                                                        active={activeView.kind === 'chat' && currentTask?.id === task.id && (!currentSession || !expanded)}
                                                        onSelect={() => {
                                                            const switchingToDifferentTask = currentTask?.id !== task.id;
                                                            switchTask(task.id);
                                                            onNavigate(CHAT_VIEW);
                                                            if (switchingToDifferentTask) {
                                                                setExpandedTaskIds((prev) => new Set(prev).add(task.id));
                                                            } else {
                                                                toggleTask(task.id);
                                                            }
                                                        }}
                                                        editor={editing ? (
                                                            <Input
                                                                className="mr-[30px] h-6 min-w-0 flex-auto rounded-md border border-border bg-[var(--frame-surface)] px-1.5 py-0 text-ui-sm text-foreground shadow-none outline-none focus-visible:border-brand/45 focus-visible:ring-0"
                                                                value={editTaskName}
                                                                onChange={(event) => setEditTaskName(event.target.value)}
                                                                onKeyDown={(event) => {
                                                                    if (event.key === 'Enter') commitTaskName(task.id);
                                                                    if (event.key === 'Escape') setEditingTaskId(null);
                                                                }}
                                                                onBlur={() => commitTaskName(task.id)}
                                                                autoFocus
                                                                aria-label={task.name}
                                                            />
                                                        ) : undefined}
                                                        actions={editing ? (
                                                            <TreeAction label={t('common.save')} onClick={() => commitTaskName(task.id)} preventBlur>
                                                                <Check size={14} aria-hidden="true" />
                                                            </TreeAction>
                                                        ) : (
                                                            <>
                                                                <TreeAction label={t('session.create')} onClick={() => {
                                                                    setExpandedTaskIds((prev) => new Set(prev).add(task.id));
                                                                    createSession(task.id);
                                                                    onNavigate(CHAT_VIEW);
                                                                    onCloseMobile?.();
                                                                }}>
                                                                    <Plus size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                                <TreeAction label={t('common.edit')} onClick={() => { setEditTaskName(task.name); setEditingTaskId(task.id); }}>
                                                                    <Edit3 size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                                <TreeAction label={t('common.delete')} tone="danger" onClick={() => setPendingDelete({ kind: 'task', id: task.id, name: task.name })}>
                                                                    <Trash2 size={14} aria-hidden="true" />
                                                                </TreeAction>
                                                            </>
                                                        )}
                                                    />
                                                    {expanded && (
                                                        <TreeGroup depth={0}>
                                                            {visibleSessions.length === 0 && <TreeNote depth={1}>{t('session.empty')}</TreeNote>}
                                                            {visibleSessions.map((session) => {
                                                                const editingSess = editingSessionId === session.id;
                                                                const sessionMeta = formatRelativeTime(session.updatedAt ?? session.createdAt, t) || undefined;
                                                                return (
                                                                    <TreeRow
                                                                        key={session.id}
                                                                        depth={1}
                                                                        icon={<MessageSquare size={15} />}
                                                                        label={session.name}
                                                                        title={session.name}
                                                                        meta={sessionMeta}
                                                                        active={activeView.kind === 'chat' && currentSession?.id === session.id}
                                                                        onSelect={() => {
                                                                            switchSession(session.id);
                                                                            onNavigate(CHAT_VIEW);
                                                                            onCloseMobile?.();
                                                                        }}
                                                                        editor={editingSess ? (
                                                                            <Input
                                                                                className="mr-[30px] h-6 min-w-0 flex-auto rounded-md border border-border bg-[var(--frame-surface)] px-1.5 py-0 text-ui-sm text-foreground shadow-none outline-none focus-visible:border-brand/45 focus-visible:ring-0"
                                                                                value={editSessionName}
                                                                                onChange={(event) => setEditSessionName(event.target.value)}
                                                                                onKeyDown={(event) => {
                                                                                    if (event.key === 'Enter') commitSessionName(session.id);
                                                                                    if (event.key === 'Escape') setEditingSessionId(null);
                                                                                }}
                                                                                onBlur={() => commitSessionName(session.id)}
                                                                                autoFocus
                                                                                aria-label={session.name}
                                                                            />
                                                                        ) : undefined}
                                                                        actions={editingSess ? (
                                                                            <TreeAction label={t('common.save')} onClick={() => commitSessionName(session.id)} preventBlur>
                                                                                <Check size={14} aria-hidden="true" />
                                                                            </TreeAction>
                                                                        ) : (
                                                                            <>
                                                                                <TreeAction label={t('session.rename')} onClick={() => { setEditSessionName(session.name); setEditingSessionId(session.id); }}>
                                                                                    <Edit3 size={14} aria-hidden="true" />
                                                                                </TreeAction>
                                                                                <TreeAction label={t('common.delete')} tone="danger" onClick={() => setPendingDelete({ kind: 'session', id: session.id, name: session.name })}>
                                                                                    <Trash2 size={14} aria-hidden="true" />
                                                                                </TreeAction>
                                                                            </>
                                                                        )}
                                                                    />
                                                                );
                                                            })}
                                                        </TreeGroup>
                                                    )}
                                                </React.Fragment>
                                            );
                                        })
                                    )}

                                    <TreeRow
                                        depth={0}
                                        icon={<LibraryBig size={15} />}
                                        label={t('sidebar.knowledge')}
                                        title={t('sidebar.knowledge')}
                                        meta={knowledgeMetaCount > 0 ? String(knowledgeMetaCount) : undefined}
                                        expanded={effectiveKnowledgeExpanded}
                                        onSelect={() => setKnowledgeExpanded((prev) => !prev)}
                                        actions={effectiveKnowledgeExpanded ? (
                                            <>
                                                <TreeAction label={t('common.knowledgeNew')} onClick={handleNewKnowledgeFile}>
                                                    <FilePen size={14} aria-hidden="true" />
                                                </TreeAction>
                                                <TreeAction label={t('common.knowledgeImport')} onClick={() => knowledgeImportInputRef.current?.click()}>
                                                    <FileUp size={14} aria-hidden="true" />
                                                </TreeAction>
                                            </>
                                        ) : undefined}
                                    />
                                    <Input
                                        ref={knowledgeImportInputRef}
                                        type="file"
                                        multiple
                                        accept=".md,.markdown,.txt"
                                        hidden
                                        onChange={(event) => { void handleImportKnowledge(event); }}
                                    />
                                    {effectiveKnowledgeExpanded && (
                                        <TreeGroup depth={0}>
                                            {loadingKnowledge && knowledgeFiles.length === 0 ? (
                                                <TreeNote depth={1} role="status">{t('common.loading')}</TreeNote>
                                            ) : filteredKnowledgeTree.length === 0 ? (
                                                <TreeNote depth={1}>{t('common.noKnowledgeFiles')}</TreeNote>
                                            ) : filteredKnowledgeTree.map(renderKnowledgeNode)}
                                        </TreeGroup>
                                    )}
                                </div>
                            </section>

                            <div className="mx-1 border-t border-border" />

                            <section aria-label={t('sidebar.global')}>
                                <div className="mb-1 px-2 text-2xs font-medium text-muted-foreground">
                                    {t('sidebar.global')}
                                </div>
                                <div className="space-y-0.5">
                                    {SETTINGS_SECTIONS.map(({ id, icon: Icon }) => (
                                        <TreeRow
                                            key={id}
                                            depth={0}
                                            icon={<Icon size={15} />}
                                            label={t(`settings.${id}`)}
                                            title={t(`settings.${id}`)}
                                            active={isSettingsView(id)}
                                            onSelect={() => { onNavigate({ kind: 'settings', section: id }); onCloseMobile?.(); }}
                                        />
                                    ))}
                                </div>
                            </section>
                        </div>
                    )}
                </div>

                <div className={cn('mt-auto flex shrink-0 border-t border-border', collapsed ? 'flex-col items-center gap-1 px-2 pt-2' : 'items-center justify-between px-3 pt-2.5')}>
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className={UTILITY_ICON_BTN}
                        onClick={onTogglePinned}
                        aria-expanded={pinned}
                        aria-controls="workspace-sidebar"
                        title={pinned ? t('sidebar.close') : t('sidebar.open')}
                        aria-label={pinned ? t('sidebar.close') : t('sidebar.open')}
                    >
                        <PanelLeft size={16} aria-hidden="true" />
                    </Button>
                    <div className={cn('flex items-center gap-1', collapsed && 'flex-col')}>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className={UTILITY_ICON_BTN}
                            onClick={toggleLanguage}
                            title={t('sidebar.langToggle')}
                            aria-label={t('sidebar.langToggle')}
                        >
                            <Languages size={16} aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className={UTILITY_ICON_BTN}
                            onClick={() => showToast(profileLabel)}
                            title={profileLabel}
                            aria-label={profileLabel}
                        >
                            <User size={16} aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className={UTILITY_ICON_BTN}
                            onClick={() => void logout()}
                            title={t('sidebar.logout')}
                            aria-label={t('sidebar.logout')}
                        >
                            <LogOut size={16} aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            </nav>

            <Dialog
                open={editorOpen && selectedFile !== null}
                onOpenChange={(open) => { if (!open) closeEditor(); }}
                onOpenChangeComplete={(open) => { if (!open) resetEditor(); }}
            >
                {selectedFile && (
                    <DialogContent
                        showCloseButton={false}
                        overlayClassName="z-modal bg-overlay backdrop-blur-[6px] supports-backdrop-filter:backdrop-blur-[6px] motion-reduce:animate-none"
                        className="z-modal flex h-full max-h-none w-[calc(100vw-32px)] max-w-none flex-col gap-0 overflow-hidden rounded-xl bg-background p-0 text-[length:inherit] shadow-modal ring-0 motion-reduce:animate-none sm:max-w-none min-[421px]:h-[calc(100%-16px)] min-[721px]:h-[80vh] min-[721px]:max-h-[90vh] min-[721px]:w-[800px] min-[721px]:max-w-[calc(100vw-32px)]"
                    >
                        <div className="flex items-start justify-between gap-3 border-b border-border bg-paper px-5 py-4">
                            <div className="min-w-0 flex-1">
                                <DialogTitle className="flex items-center gap-2 text-ui-md font-medium text-foreground"><FileText size={16} className="shrink-0" aria-hidden="true" /><span>{knowledgeLabel(selectedFile, t)}</span></DialogTitle>
                                {knowledgeDescription && (
                                    <DialogDescription className="mt-1 pl-6 text-xs text-muted-foreground">{knowledgeDescription}</DialogDescription>
                                )}
                            </div>
                            <div className="flex shrink-0 gap-1">
                                {isMarkdown && !isEditing && !selectedFile.readOnly && <Button type="button" variant="unstyled" size="none" className="inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-body transition-colors hover:bg-muted hover:text-foreground" onClick={() => setIsEditing(true)} title={t('editor.edit')} aria-label={t('editor.edit')}><Edit3 size={14} aria-hidden="true" /></Button>}
                                {isEditing && <Button type="button" variant="unstyled" size="none" className="inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-body transition-colors hover:bg-success-soft hover:text-success" onClick={handleSave} disabled={saving} title={t('editor.save')} aria-label={t('editor.save')}><Save size={14} aria-hidden="true" /></Button>}
                                <Button type="button" variant="unstyled" size="none" className="inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-body transition-colors hover:bg-muted hover:text-foreground" onClick={closeEditor} title={t('editor.close')} aria-label={t('editor.close')}><X size={14} aria-hidden="true" /></Button>
                            </div>
                        </div>
                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                            {isMarkdown && !isEditing ? (
                                <div className="min-h-0 flex-1 overflow-auto px-6 py-5"><div className={`leading-[1.7] text-foreground ${MARKDOWN_DOCUMENT}`}><ReactMarkdown remarkPlugins={[remarkGfm]}>{parsedKnowledge.body}</ReactMarkdown></div></div>
                            ) : !isEditing ? (
                                <div className="min-h-0 flex-1 overflow-auto px-6 py-5"><pre className="m-0 font-mono text-ui-base leading-relaxed break-words whitespace-pre-wrap">{fileContent}</pre></div>
                            ) : (
                                <Textarea
                                    aria-label={knowledgeLabel(selectedFile, t)}
                                    className="min-h-0 w-full flex-1 resize-none overflow-auto rounded-none border-0 bg-background p-4 font-mono text-ui-base leading-relaxed text-foreground shadow-none focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                                    value={fileContent}
                                    onChange={(event) => setFileContent(event.target.value)}
                                />
                            )}
                        </div>
                    </DialogContent>
                )}
            </Dialog>
            <Dialog open={newKnowledgeDialogOpen} onOpenChange={setNewKnowledgeDialogOpen}>
                <DialogContent overlayClassName="z-modal bg-overlay backdrop-blur-[4px] motion-reduce:animate-none" className="z-modal sm:max-w-md">
                    <form onSubmit={confirmNewKnowledgeFile} className="grid gap-4">
                        <DialogHeader>
                            <DialogTitle>{t('common.knowledgeNewTitle')}</DialogTitle>
                            <DialogDescription>{t('common.knowledgePathHint')}</DialogDescription>
                        </DialogHeader>
                        <Input
                            autoFocus
                            value={newKnowledgePath}
                            onChange={(event) => setNewKnowledgePath(event.target.value)}
                            placeholder="doc/notes.md"
                            spellCheck={false}
                            aria-label={t('common.knowledgeNamePrompt')}
                        />
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => setNewKnowledgeDialogOpen(false)}>{t('common.cancel')}</Button>
                            <Button type="submit" disabled={!newKnowledgePath.trim() || newKnowledgePath.trim().endsWith('/')}>{t('common.create')}</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
                <DialogContent overlayClassName="z-modal bg-overlay backdrop-blur-[4px] motion-reduce:animate-none" className="z-modal sm:max-w-md">
                    {pendingDelete && (
                        <>
                            <DialogHeader>
                                <DialogTitle>{t('common.confirmDeleteTitle')}</DialogTitle>
                                <DialogDescription>
                                    {(pendingDelete.kind === 'task' ? t('task.confirmDelete') : t('session.confirmDelete')).replace('{name}', pendingDelete.name)}
                                </DialogDescription>
                            </DialogHeader>
                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={() => setPendingDelete(null)}>{t('common.cancel')}</Button>
                                <Button
                                    type="button"
                                    variant="destructive"
                                    onClick={() => {
                                        if (pendingDelete.kind === 'task') deleteTask(pendingDelete.id);
                                        else deleteSession(pendingDelete.id);
                                        setPendingDelete(null);
                                    }}
                                >
                                    {t('common.delete')}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
};

export default React.memo(Sidebar);
