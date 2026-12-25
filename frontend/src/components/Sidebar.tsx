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
import { NAV_EXPANDED, NAV_ITEM, NAV_TEXT, SectionHeader, TREE, TreeAction, TreeGroup, TreeNote, TreeRow } from './SidebarTree';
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
    /** Pinned open (true) or collapsed to the rail (false), independent of hover peeking. */
    pinned?: boolean;
    onExpand?: () => void;
    onTogglePinned?: () => void;
    onCloseMobile?: () => void;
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

/** Footer entries sit a little tighter than the main ones, and keep their height on the rail. */
const FOOTER_ITEM = 'min-h-8 justify-start rounded-md group-data-[rail=true]/sidebar:h-auto group-data-[rail=true]/sidebar:min-h-9';

const Sidebar: React.FC<SidebarProps> = ({ activeView, onNavigate, collapsed = false, pinned = true, onExpand, onTogglePinned, onCloseMobile }) => {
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

    const [tasksExpanded, setTasksExpanded] = useState(true);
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
    const [settingsExpanded, setSettingsExpanded] = useState(activeView.kind === 'settings');
    const [knowledgeFiles, setKnowledgeFiles] = useState<KnowledgeFile[]>([]);
    const [loadingKnowledge, setLoadingKnowledge] = useState(false);
    const [knowledgeExpandedPaths, setKnowledgeExpandedPaths] = useState<Set<string>>(new Set(['doc']));
    const [editorOpen, setEditorOpen] = useState(false);
    const [selectedFile, setSelectedFile] = useState<KnowledgeFile | null>(null);
    const [fileContent, setFileContent] = useState('');
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const knowledgeImportInputRef = useRef<HTMLInputElement>(null);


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
            setKnowledgeFiles(response.files);
        } catch {
            showToast(t('knowledge.loadFailed'), 'error');
        } finally {
            setLoadingKnowledge(false);
        }
    }, [showToast, t]);

    useEffect(() => {
        if (knowledgeExpanded) void loadKnowledgeFiles();
    }, [knowledgeExpanded, loadKnowledgeFiles]);

    useEffect(() => {
        if (!currentTask?.id) return;
        setExpandedTaskIds((prev) => (prev.has(currentTask.id) ? prev : new Set(prev).add(currentTask.id)));
    }, [currentTask?.id]);


    useEffect(() => {
        if (activeView.kind === 'settings') {
            setSettingsExpanded(true);
            setTasksExpanded(false);
            setKnowledgeExpanded(false);
        }
    }, [activeView.kind]);

    const toggleExclusiveSection = (section: 'tasks' | 'knowledge') => {
        // From the icon rail, a section icon expands the sidebar straight into that section.
        const open = (current: boolean) => (collapsed ? true : !current);
        if (collapsed) onExpand?.();
        setTasksExpanded(section === 'tasks' ? open(tasksExpanded) : false);
        setKnowledgeExpanded(section === 'knowledge' ? open(knowledgeExpanded) : false);
    };

    const toggleSettings = () => {
        const nextExpanded = collapsed ? true : !settingsExpanded;
        if (collapsed) onExpand?.();
        setSettingsExpanded(nextExpanded);
        if (nextExpanded) {
            setTasksExpanded(false);
            setKnowledgeExpanded(false);
        }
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
        setNewKnowledgeDialogOpen(false);
        setSelectedFile({ name: fileName.split('/').pop() || fileName, path: fileName, size: 0, modified_at: new Date().toISOString(), type: 'file' });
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

    const normalizedQuery = searchQuery.trim().toLowerCase();

    const filteredTasks = useMemo(() => {
        if (!normalizedQuery) return tasks;
        return tasks.filter((task) => {
            if (task.name.toLowerCase().includes(normalizedQuery)) return true;
            return sessions.some(
                (session) => session.taskId === task.id && session.name.toLowerCase().includes(normalizedQuery),
            );
        });
    }, [normalizedQuery, sessions, tasks]);

    const filteredKnowledgeFiles = useMemo(() => {
        if (!normalizedQuery) return knowledgeFiles;
        return knowledgeFiles.filter((file) =>
            [file.name, file.title, file.path, file.knowledgeId]
                .filter(Boolean)
                .some((field) => field!.toLowerCase().includes(normalizedQuery)),
        );
    }, [knowledgeFiles, normalizedQuery]);

    const knowledgeFileTree = useMemo<KnowledgeFileNode[]>(() => {
        const pathMap = new Map<string, KnowledgeFileNode>();
        filteredKnowledgeFiles.forEach((file) => {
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
    }, [filteredKnowledgeFiles]);

    const renderKnowledgeNode = (node: KnowledgeFileNode): React.ReactNode => {
        const { item, children, level } = node;
        const isDirectory = item.type === 'directory';
        const hasChildren = isDirectory || children.length > 0;
        const expanded = knowledgeExpandedPaths.has(item.path);
        return (
            <React.Fragment key={item.path}>
                <TreeRow
                    depth={level}
                    icon={isDirectory ? <Folder size={15} /> : <FileText size={15} />}
                    label={item.knowledgeId ? (item.title ?? item.name) : item.name}
                    title={isDirectory ? item.path : [knowledgeLabel(item, t), item.description, item.path, item.readOnly ? t('common.knowledgeBuiltinHint') : item.hasContent === false ? t('common.knowledgePlaceholderHint') : ''].filter(Boolean).join('\n')}
                    expanded={hasChildren ? expanded : undefined}
                    active={!isDirectory && editorOpen && selectedFile?.path === item.path}
                    onSelect={() => hasChildren ? toggleKnowledgePath(item.path) : void openKnowledgeFile(item)}
                />
                {expanded && children.length > 0 && (
                    <TreeGroup depth={level}>{children.map(renderKnowledgeNode)}</TreeGroup>
                )}
            </React.Fragment>
        );
    };

    const isMarkdown = selectedFile?.name.toLowerCase().endsWith('.md');
    const parsedKnowledge = useMemo(() => parseKnowledgeFrontmatter(fileContent), [fileContent]);
    const knowledgeDescription = selectedFile?.description || parsedKnowledge.description;

    const handleCreateTask = () => {
        void createTask().then((created) => {
            if (!created) return;
            onNavigate(CHAT_VIEW);
            onCloseMobile?.();
            showToast(t('task.created'));
        });
    };

    return (
        <>
            <nav
                id="workspace-sidebar"
                data-rail={collapsed ? 'true' : undefined}
                className="group/sidebar relative m-0 flex h-full w-full max-w-none min-w-0 shrink-0 flex-col justify-between overflow-hidden rounded-none border-0 bg-transparent p-0 pb-2.5 shadow-none"
                aria-label={t('sidebar.navigation')}
            >
                <div className={cn('flex h-12 flex-none items-center border-b border-border', collapsed ? 'justify-center px-2' : 'justify-between gap-1.5 pr-2 pl-3')}>
                    {!collapsed && (
                        <div className="flex min-w-0 items-center text-lg leading-none font-bold tracking-[-0.04em] text-foreground [&_.brand-wordmark]:h-[19px]"><BrandWordmark title="yourdb" /></div>
                    )}
                    <div className="flex shrink-0 items-center gap-1">
                        {!collapsed && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 gap-1 px-2 text-xs font-medium"
                                title={t('sidebar.newTask')}
                                aria-label={t('sidebar.newTask')}
                                onClick={handleCreateTask}
                            >
                                <Plus size={13} aria-hidden="true" />
                                <span>{t('sidebar.newTask')}</span>
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand pointer-fine:hover:bg-[var(--tree-row-hover)] pointer-fine:hover:text-foreground"
                            onClick={onTogglePinned}
                            aria-expanded={pinned}
                            aria-controls="workspace-sidebar"
                            title={pinned ? t('sidebar.close') : t('sidebar.open')}
                            aria-label={pinned ? t('sidebar.close') : t('sidebar.open')}
                        >
                            <PanelLeft size={16} aria-hidden="true" />
                        </Button>
                    </div>
                </div>
                {!collapsed && (
                    <div className="shrink-0 px-2.5 pt-2.5 pb-1">
                        <div className="relative flex items-center">
                            <Search size={14} className="pointer-events-none absolute left-2.5 text-faint" aria-hidden="true" />
                            <Input
                                variant="subtle"
                                type="search"
                                value={searchQuery}
                                onChange={(event) => setSearchQuery(event.target.value)}
                                placeholder={t('sidebar.searchPlaceholder')}
                                aria-label={t('sidebar.searchPlaceholder')}
                                className="h-8 pr-7 pl-8 text-[12.5px] [&::-webkit-search-cancel-button]:appearance-none"
                            />
                            {searchQuery && (
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-faint transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                                    onClick={() => setSearchQuery('')}
                                    aria-label={t('sidebar.searchClear')}
                                    title={t('sidebar.searchClear')}
                                >
                                    <X size={12} aria-hidden="true" />
                                </Button>
                            )}
                        </div>
                    </div>
                )}
                <div className={cn('scrollable-area min-h-0 flex-1 pt-2', collapsed ? 'px-2' : 'px-2')}>
                    <div className={cn('flex flex-col', collapsed ? 'items-center gap-1' : 'gap-0.5')}>
                        {collapsed && (
                            <Button type="button" variant="unstyled" size="none" className={cn(NAV_ITEM, 'mb-1')} title={t('sidebar.newTask')} aria-label={t('sidebar.newTask')} onClick={handleCreateTask}>
                                <Plus className="shrink-0" size={16} aria-hidden="true" />
                                <span className={NAV_TEXT}>{t('sidebar.newTask')}</span>
                            </Button>
                        )}

                        <SectionHeader
                            icon={<ListChecks className="shrink-0" size={16} />}
                            label={t('sidebar.currentTask')}
                            expanded={tasksExpanded}
                            active={activeView.kind === 'chat'}
                            onToggle={() => toggleExclusiveSection('tasks')}
                        />
                        {!collapsed && tasksExpanded && (
                            <div className={TREE}>
                                {normalizedQuery && filteredTasks.length === 0 && (
                                    <TreeNote depth={0}>{t('sidebar.searchEmpty')}</TreeNote>
                                )}
                                {filteredTasks.map((task) => {
                                    const taskSessions = sessions.filter((session) => session.taskId === task.id);
                                    const visibleSessions = normalizedQuery && !task.name.toLowerCase().includes(normalizedQuery)
                                        ? taskSessions.filter((session) => session.name.toLowerCase().includes(normalizedQuery))
                                        : taskSessions;
                                    const expanded = Boolean(normalizedQuery) || expandedTaskIds.has(task.id);
                                    const editing = editingTaskId === task.id;

                                    // Flatten single-session tasks into a single conversation row.
                                    if (taskSessions.length === 1) {
                                        const singleSession = taskSessions[0];
                                        const flatLabel = singleSession.name || task.name;
                                        return (
                                            <TreeRow
                                                key={task.id}
                                                depth={0}
                                                icon={<MessageSquare size={15} />}
                                                label={flatLabel}
                                                title={flatLabel}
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

                                    return (
                                        <React.Fragment key={task.id}>
                                            <TreeRow
                                                depth={0}
                                                icon={<Folder size={15} />}
                                                label={task.name}
                                                title={task.name}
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
                                                        return (
                                                            <TreeRow
                                                                key={session.id}
                                                                depth={1}
                                                                icon={<MessageSquare size={15} />}
                                                                label={session.name}
                                                                title={session.name}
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
                                })}
                            </div>
                        )}

                        <SectionHeader
                            icon={<LibraryBig className="shrink-0" size={16} />}
                            label={t('sidebar.knowledge')}
                            expanded={knowledgeExpanded}
                            onToggle={() => toggleExclusiveSection('knowledge')}
                            actions={!collapsed && (
                                <>
                                    <TreeAction label={t('common.knowledgeNew')} onClick={handleNewKnowledgeFile}>
                                        <FilePen size={14} aria-hidden="true" />
                                    </TreeAction>
                                    <TreeAction label={t('common.knowledgeImport')} onClick={() => knowledgeImportInputRef.current?.click()}>
                                        <FileUp size={14} aria-hidden="true" />
                                    </TreeAction>
                                </>
                            )}
                        />
                        <Input
                            ref={knowledgeImportInputRef}
                            type="file"
                            multiple
                            accept=".md,.markdown,.txt"
                            hidden
                            onChange={(event) => { void handleImportKnowledge(event); }}
                        />
                        {!collapsed && knowledgeExpanded && (
                            <div className={TREE}>
                                {loadingKnowledge && knowledgeFiles.length === 0 ? (
                                    <TreeNote depth={0} role="status">{t('common.loading')}</TreeNote>
                                ) : knowledgeFileTree.length === 0 ? (
                                    <TreeNote depth={0}>{normalizedQuery ? t('sidebar.searchEmpty') : t('common.noKnowledgeFiles')}</TreeNote>
                                ) : knowledgeFileTree.map(renderKnowledgeNode)}
                            </div>
                        )}
                    </div>
                </div>

                <div className={cn('mt-auto flex shrink-0 flex-col gap-0.5 border-t border-border pt-2', collapsed ? 'items-center px-2' : 'px-2')}>
                    {!collapsed && (
                        <div className="px-2 pt-0.5 pb-1 text-[11px] font-medium text-faint">
                            {t('sidebar.global')}
                        </div>
                    )}
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className={cn(NAV_ITEM, FOOTER_ITEM, activeView.kind === 'settings' && NAV_EXPANDED)}
                        onClick={toggleSettings}
                        aria-expanded={settingsExpanded}
                        title={t('sidebar.settings')}
                        aria-label={t('sidebar.settings')}
                    >
                        <Settings className="shrink-0" size={16} />
                        <span className={NAV_TEXT}>{t('sidebar.settings')}</span>
                    </Button>
                    {!collapsed && settingsExpanded && (
                        <div className={cn(TREE, 'mb-0.5')}>
                            {SETTINGS_SECTIONS.map(({ id, icon: Icon }) => (
                                <TreeRow
                                    key={id}
                                    depth={0}
                                    icon={<Icon size={14} />}
                                    label={t(`settings.${id}`)}
                                    title={t(`settings.${id}`)}
                                    active={isSettingsView(id)}
                                    onSelect={() => { onNavigate({ kind: 'settings', section: id }); onCloseMobile?.(); }}
                                />
                            ))}
                        </div>
                    )}
                    <Button type="button" variant="unstyled" size="none" className={cn(NAV_ITEM, FOOTER_ITEM)} onClick={toggleLanguage} title={t('sidebar.langToggle')} aria-label={t('sidebar.langToggle')}>
                        <Languages className="shrink-0" size={16} aria-hidden="true" />
                        <span className={NAV_TEXT}>{t('sidebar.language')}</span>
                    </Button>
                    <div className={cn(NAV_ITEM, FOOTER_ITEM, 'cursor-default pointer-fine:hover:bg-transparent pointer-fine:hover:text-body')} title={user?.username || displayName}>
                        <User className="shrink-0 text-muted-foreground" size={16} />
                        <span className={NAV_TEXT}>{displayName}</span>
                    </div>
                    <Button type="button" variant="unstyled" size="none" className={cn(NAV_ITEM, FOOTER_ITEM)} onClick={() => void logout()} title={t('sidebar.logout')} aria-label={t('sidebar.logout')}>
                        <LogOut className="shrink-0" size={16} />
                        <span className={NAV_TEXT}>{t('sidebar.logout')}</span>
                    </Button>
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
