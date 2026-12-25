import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Paperclip, Trash2, Upload, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { uploadWorkspaceFile } from '../api/client';
import {
    deleteWorkspaceFileViaRuntime,
    listWorkspaceFilesViaRuntime,
    type RuntimeWorkspaceFile,
} from '../api/runtime-client';
import { useLanguage } from '../context/LanguageContext';
import { usePreview } from '../context/PreviewContext';
import { useSession } from '../hooks/useSession';
import {
    resolveWorkspaceDownloadUrl,
    resolveWorkspacePreviewUrl,
} from '../utils/resolveInternalUrl';
import { FileIcon } from './FileIcons';

export type WorkspaceFileCategory = 'all' | 'dashboards' | 'reports' | 'output' | 'data' | 'uploads';

const PREVIEWABLE_EXTENSIONS = new Set([
    'csv', 'gif', 'htm', 'html', 'jpeg', 'jpg', 'json', 'log', 'md', 'markdown', 'png', 'svg', 'txt', 'webp',
]);

const IMAGE_EXTENSIONS = new Set(['gif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);

const FILTER_TABS: readonly { id: WorkspaceFileCategory; labelKey: string }[] = [
    { id: 'all', labelKey: 'files.filterAll' },
    { id: 'dashboards', labelKey: 'files.filterDashboards' },
    { id: 'reports', labelKey: 'files.filterReports' },
    { id: 'output', labelKey: 'files.filterOutput' },
    { id: 'data', labelKey: 'files.filterData' },
    { id: 'uploads', labelKey: 'files.filterUploads' },
];

export function categorizeWorkspaceFile(relativePath: string): Exclude<WorkspaceFileCategory, 'all'> {
    const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '');
    const slashIndex = normalized.indexOf('/');
    if (slashIndex === -1) return 'uploads';
    const root = normalized.slice(0, slashIndex).toLowerCase();
    if (root === 'dashboards') return 'dashboards';
    if (root === 'reports') return 'reports';
    if (root === 'output') return 'output';
    if (root === 'data') return 'data';
    return 'output';
}

function getFileName(relativePath: string): string {
    const normalized = relativePath.replaceAll('\\', '/');
    return normalized.split('/').pop() || normalized;
}

function getFileExtension(fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(modifiedAt: number, t: (key: string) => string): string {
    if (!Number.isFinite(modifiedAt) || modifiedAt <= 0) return '';
    const diffMs = Math.max(0, Date.now() - modifiedAt);
    const minutes = Math.floor(diffMs / 60_000);
    if (minutes < 1) return t('files.justNow');
    if (minutes < 60) return t('files.minutesAgo').replace('{n}', String(minutes));
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('files.hoursAgo').replace('{n}', String(hours));
    const days = Math.floor(hours / 24);
    return t('files.daysAgo').replace('{n}', String(days));
}

function resolveScopedDownloadHref(filePath: string, sessionId: string): string {
    const resolved = resolveWorkspaceDownloadUrl(filePath, sessionId);
    if (resolved && (/^(?:https?:|data-agent:)/i.test(resolved) || resolved.startsWith('/'))) {
        return resolved;
    }
    return resolveWorkspacePreviewUrl(`/workspace/files/preview?path=${encodeURIComponent(`${sessionId}/${filePath}`)}`, sessionId);
}

interface SessionFileState {
    sessionId: string;
    items: RuntimeWorkspaceFile[];
    loaded: boolean;
    loadError: boolean;
}

interface PendingDeleteTarget {
    sessionId: string;
    file: RuntimeWorkspaceFile;
}

interface WorkspaceFilesDrawerProps {
    onClose: () => void;
    /** When true, renders body content inside WorkspaceInspector without its own aside or header chrome. */
    embedded?: boolean;
    /** Notifies the host shell when the current session's file count changes. */
    onFileCountChange?: (count: number) => void;
}

const WorkspaceFilesDrawer: React.FC<WorkspaceFilesDrawerProps> = ({ onClose, embedded = false, onFileCountChange }) => {
    const { t } = useLanguage();
    const { openPreview } = usePreview();
    const {
        currentSession,
        setAttachedFiles,
        toggleAttachedFile,
        isFileAttached,
    } = useSession();

    const sessionId = currentSession?.id ?? '';
    const [sessionState, setSessionState] = useState<SessionFileState>({
        sessionId: '',
        items: [],
        loaded: false,
        loadError: false,
    });
    const [activeCategory, setActiveCategory] = useState<WorkspaceFileCategory>('all');
    const [isLoading, setIsLoading] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadError, setUploadError] = useState(false);
    const [deleteError, setDeleteError] = useState(false);
    const [pendingDelete, setPendingDelete] = useState<PendingDeleteTarget | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [isDraggingOver, setIsDraggingOver] = useState(false);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const fetchSeqRef = useRef(0);
    const activeSessionIdRef = useRef(sessionId);
    activeSessionIdRef.current = sessionId;

    const isCurrentSessionState = sessionState.sessionId === sessionId;
    const files = useMemo(
        () => (isCurrentSessionState ? sessionState.items : []),
        [isCurrentSessionState, sessionState.items],
    );

    useEffect(() => {
        onFileCountChange?.(files.length);
    }, [files.length, onFileCountChange]);
    const loadError = isCurrentSessionState ? sessionState.loadError : false;
    const activePendingDelete = pendingDelete && pendingDelete.sessionId === sessionId ? pendingDelete : null;
    const isSessionLoading = Boolean(sessionId) && (!isCurrentSessionState || (isLoading && !sessionState.loaded));

    const loadFiles = useCallback(async (targetSessionId: string) => {
        const seq = ++fetchSeqRef.current;
        if (!targetSessionId) {
            setSessionState({ sessionId: '', items: [], loaded: true, loadError: false });
            setIsLoading(false);
            return;
        }
        setIsLoading(true);
        setSessionState((prev) =>
            prev.sessionId === targetSessionId
                ? { ...prev, loadError: false }
                : { sessionId: targetSessionId, items: [], loaded: false, loadError: false },
        );
        try {
            const list = await listWorkspaceFilesViaRuntime(targetSessionId);
            if (fetchSeqRef.current !== seq || activeSessionIdRef.current !== targetSessionId) return;
            setSessionState({ sessionId: targetSessionId, items: list, loaded: true, loadError: false });
        } catch (error) {
            if (fetchSeqRef.current !== seq || activeSessionIdRef.current !== targetSessionId) return;
            console.error('Failed to load session files:', error);
            setSessionState({ sessionId: targetSessionId, items: [], loaded: true, loadError: true });
        } finally {
            if (fetchSeqRef.current === seq && activeSessionIdRef.current === targetSessionId) {
                setIsLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        setActiveCategory('all');
        setUploadError(false);
        setDeleteError(false);
        setPendingDelete(null);
        setIsDeleting(false);
        setIsUploading(false);
        setSessionState({ sessionId, items: [], loaded: false, loadError: false });
        void loadFiles(sessionId);
    }, [loadFiles, sessionId]);

    useEffect(() => {
        if (!sessionId) return;
        const handleWorkspaceUpdated = () => {
            if (activeSessionIdRef.current === sessionId) {
                void loadFiles(sessionId);
            }
        };
        window.addEventListener('workspace_updated', handleWorkspaceUpdated);
        return () => window.removeEventListener('workspace_updated', handleWorkspaceUpdated);
    }, [loadFiles, sessionId]);

    const filteredFiles = useMemo(() => {
        if (activeCategory === 'all') return files;
        return files.filter((item) => categorizeWorkspaceFile(item.path) === activeCategory);
    }, [activeCategory, files]);

    const handleUploadFiles = useCallback(async (selectedFiles: File[]) => {
        const targetSessionId = activeSessionIdRef.current;
        if (!targetSessionId || selectedFiles.length === 0 || isUploading) return;
        setIsUploading(true);
        setUploadError(false);
        let uploadedAny = false;
        try {
            for (const file of selectedFiles) {
                if (activeSessionIdRef.current !== targetSessionId) break;
                await uploadWorkspaceFile(file, targetSessionId);
                uploadedAny = true;
            }
        } catch (error) {
            if (activeSessionIdRef.current === targetSessionId) {
                console.error('Failed to upload workspace files:', error);
                setUploadError(true);
            }
        } finally {
            if (activeSessionIdRef.current === targetSessionId) {
                setIsUploading(false);
                if (uploadedAny) {
                    await loadFiles(targetSessionId);
                    if (activeSessionIdRef.current === targetSessionId) {
                        window.dispatchEvent(new CustomEvent('workspace_updated'));
                    }
                }
            }
        }
    }, [isUploading, loadFiles]);

    const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        const selected = event.target.files ? Array.from(event.target.files) : [];
        event.target.value = '';
        void handleUploadFiles(selected);
    };

    const handleDragEnter = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current += 1;
        setIsDraggingOver(true);
    };

    const handleDragOver = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
    };

    const handleDragLeave = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDraggingOver(false);
    };

    const handleDrop = (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = 0;
        setIsDraggingOver(false);
        if (event.dataTransfer.files.length > 0) {
            void handleUploadFiles(Array.from(event.dataTransfer.files));
        }
    };

    const handlePreview = (file: RuntimeWorkspaceFile, ownerSessionId: string) => {
        if (!ownerSessionId || ownerSessionId !== sessionId || activeSessionIdRef.current !== ownerSessionId) return;
        const name = getFileName(file.path);
        const ext = getFileExtension(name);
        const previewUrl = resolveWorkspacePreviewUrl(file.path, ownerSessionId);
        if (previewUrl) openPreview(previewUrl, name, ext);
    };

    const handleDownload = (file: RuntimeWorkspaceFile, ownerSessionId: string) => {
        if (!ownerSessionId || ownerSessionId !== sessionId || activeSessionIdRef.current !== ownerSessionId) return;
        const href = resolveScopedDownloadHref(file.path, ownerSessionId);
        const link = document.createElement('a');
        link.href = href;
        link.download = getFileName(file.path);
        document.body.appendChild(link);
        link.click();
        link.remove();
    };

    const handleToggleAttach = (filePath: string, ownerSessionId: string) => {
        if (!ownerSessionId || ownerSessionId !== sessionId || activeSessionIdRef.current !== ownerSessionId) return;
        toggleAttachedFile(filePath);
    };

    const handleRequestDelete = (file: RuntimeWorkspaceFile, ownerSessionId: string) => {
        if (!ownerSessionId || ownerSessionId !== sessionId || activeSessionIdRef.current !== ownerSessionId) return;
        setDeleteError(false);
        setPendingDelete({ sessionId: ownerSessionId, file });
    };

    const handleConfirmDelete = async () => {
        if (!activePendingDelete || !sessionId || isDeleting) return;
        const targetSessionId = activePendingDelete.sessionId;
        const targetPath = activePendingDelete.file.path;
        if (targetSessionId !== sessionId || activeSessionIdRef.current !== targetSessionId) {
            setPendingDelete(null);
            return;
        }
        setIsDeleting(true);
        setDeleteError(false);
        try {
            await deleteWorkspaceFileViaRuntime(targetPath, targetSessionId);
            setAttachedFiles((prev) => prev.filter((item) => item !== targetPath), targetSessionId);
            if (activeSessionIdRef.current !== targetSessionId) return;
            setPendingDelete(null);
            await loadFiles(targetSessionId);
            if (activeSessionIdRef.current === targetSessionId) {
                window.dispatchEvent(new CustomEvent('workspace_updated'));
            }
        } catch (error) {
            if (activeSessionIdRef.current !== targetSessionId) return;
            console.error('Failed to delete workspace file:', error);
            setDeleteError(true);
        } finally {
            if (activeSessionIdRef.current === targetSessionId) {
                setIsDeleting(false);
            }
        }
    };

    const getCategoryLabel = (filePath: string, ext: string): string => {
        const category = categorizeWorkspaceFile(filePath);
        if (category === 'dashboards') return t('files.categoryDashboard');
        if (category === 'reports') return t('files.categoryReport');
        if (category === 'data') return t('files.categoryData');
        if (category === 'uploads') return t('files.categoryUpload');
        return IMAGE_EXTENSIONS.has(ext) ? t('files.categoryChart') : t('files.categoryOutput');
    };

    const uploadButton = (
        <>
            <Input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                className="hidden"
                onChange={handleFileInputChange}
            />
            <Button
                type="button"
                variant="unstyled"
                size="none"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-input bg-card px-2.5 text-xs font-medium text-body-strong transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => fileInputRef.current?.click()}
                disabled={!sessionId || isUploading}
            >
                {isUploading ? (
                    <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
                ) : (
                    <Upload className="size-3.5 text-muted-foreground" aria-hidden="true" />
                )}
                <span>{isUploading ? t('files.uploading') : t('files.upload')}</span>
            </Button>
        </>
    );

    const bodyContent = (
        <>
            {!embedded && (
                /* Header */
                <div className="box-border flex h-14 min-h-14 items-center justify-between gap-2 border-b border-border bg-[var(--frame-surface)] px-4">
                    <div className="flex min-w-0 items-center gap-2">
                        <h2 className="m-0 truncate text-ui-md font-bold tracking-[-0.01em] text-foreground">
                            {t('files.title')}
                        </h2>
                        <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 font-mono text-2xs font-medium text-muted-foreground tabular-nums">
                            {files.length}
                        </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {uploadButton}
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                            onClick={onClose}
                            aria-label={t('common.close')}
                            title={t('common.close')}
                        >
                            <X className="size-4" aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            )}

            {/* Category filter bar */}
            {embedded ? (
                <div className="flex items-center justify-between gap-2 border-b border-border bg-[var(--frame-surface)] px-[22px] py-2.5">
                    <div
                        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                        role="group"
                        aria-label={t('files.title')}
                    >
                        {FILTER_TABS.map((tab) => {
                            const active = activeCategory === tab.id;
                            return (
                                <Button
                                    key={tab.id}
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    aria-pressed={active}
                                    className={cn(
                                        'shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
                                        active
                                            ? 'bg-hover text-foreground'
                                            : 'bg-transparent text-muted-foreground hover:bg-paper hover:text-foreground',
                                    )}
                                    onClick={() => setActiveCategory(tab.id)}
                                >
                                    {t(tab.labelKey)}
                                </Button>
                            );
                        })}
                    </div>
                    {uploadButton}
                </div>
            ) : (
                <Tabs
                    value={activeCategory}
                    onValueChange={(value) => setActiveCategory(value as WorkspaceFileCategory)}
                    className="gap-0 border-b border-border bg-[var(--frame-surface)] px-4 py-2.5"
                >
                    <TabsList
                        variant="line"
                        aria-label={t('files.title')}
                        className="flex h-auto w-full items-center justify-start gap-1 overflow-x-auto bg-transparent p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                        {FILTER_TABS.map((tab) => (
                            <TabsTrigger
                                key={tab.id}
                                value={tab.id}
                                className="h-auto flex-none shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors after:hidden hover:bg-paper hover:text-foreground focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand data-active:bg-hover data-active:text-foreground dark:data-active:bg-hover"
                            >
                                {t(tab.labelKey)}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </Tabs>
            )}

            {/* Error banners */}
            {(uploadError || deleteError) && (
                <div className={cn('border-b border-destructive-border bg-destructive-soft py-2 text-xs text-destructive', embedded ? 'px-[22px]' : 'px-4')} role="alert">
                    {uploadError ? t('files.uploadFailed') : t('files.deleteFailed')}
                </div>
            )}

            {/* File list */}
            <div className={cn('scrollable-area flex-1', embedded ? 'bg-[var(--frame-surface)]' : 'bg-paper/40')}>
                {isSessionLoading ? (
                    <div className="flex items-center justify-center gap-2 px-4 py-10 text-xs text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        <span>{t('common.loading')}</span>
                    </div>
                ) : loadError ? (
                    <div className="flex flex-col items-center gap-2.5 px-5 py-10 text-center text-xs text-muted-foreground">
                        <p className="m-0 text-body">{t('files.loadFailed')}</p>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="cursor-pointer rounded-md border border-input bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover"
                            onClick={() => void loadFiles(sessionId)}
                        >
                            {t('common.retry')}
                        </Button>
                    </div>
                ) : filteredFiles.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                        <strong className="text-ui-sm font-semibold text-foreground">
                            {files.length === 0 ? t('files.empty') : t('files.emptyFiltered')}
                        </strong>
                        {files.length === 0 && (
                            <p className="m-0 max-w-[240px] text-xs leading-relaxed text-muted-foreground">
                                {t('files.emptyHint')}
                            </p>
                        )}
                    </div>
                ) : (
                    <ul className="m-0 list-none divide-y divide-border p-0">
                        {filteredFiles.map((file) => {
                            const ownerSessionId = sessionState.sessionId;
                            const fileName = getFileName(file.path);
                            const ext = getFileExtension(fileName);
                            const canPreview = PREVIEWABLE_EXTENSIONS.has(ext);
                            const attached = isFileAttached(file.path);
                            const categoryLabel = getCategoryLabel(file.path, ext);
                            const relTime = formatRelativeTime(file.modifiedAt, t);
                            const metaParts = [categoryLabel, formatFileSize(file.size), relTime].filter(Boolean);

                            return (
                                <li
                                    key={`${ownerSessionId}:${file.path}`}
                                    className={cn('py-3 transition-colors hover:bg-hover/60', embedded ? 'px-[22px]' : 'px-4')}
                                >
                                    <div className="flex items-start gap-2.5">
                                        <div
                                            className={cn(
                                                'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg',
                                                attached
                                                    ? 'bg-brand-soft text-brand'
                                                    : 'bg-muted text-muted-foreground',
                                            )}
                                            aria-hidden="true"
                                        >
                                            <FileIcon filename={fileName} size={15} />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <p
                                                    className="m-0 truncate text-ui-sm font-medium text-foreground"
                                                    title={file.path}
                                                >
                                                    {fileName}
                                                </p>
                                                {attached && (
                                                    <span className="shrink-0 rounded-full border border-brand/25 bg-brand-soft px-2 py-0.5 text-2xs font-medium text-brand">
                                                        {t('files.attached')}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="m-0 mt-0.5 text-2xs text-muted-foreground">
                                                {metaParts.join(' · ')}
                                            </p>
                                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                                {canPreview && (
                                                    <Button
                                                        type="button"
                                                        variant="unstyled"
                                                        size="none"
                                                        className="cursor-pointer rounded-md border border-input bg-card px-2 py-0.5 text-2xs font-medium text-body-strong transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                                                        onClick={() => handlePreview(file, ownerSessionId)}
                                                    >
                                                        {t('files.preview')}
                                                    </Button>
                                                )}
                                                <Button
                                                    type="button"
                                                    variant="unstyled"
                                                    size="none"
                                                    className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                                                    onClick={() => handleDownload(file, ownerSessionId)}
                                                >
                                                    {t('files.download')}
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="unstyled"
                                                    size="none"
                                                    aria-pressed={attached}
                                                    className={cn(
                                                        'inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-0.5 text-2xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
                                                        attached
                                                            ? 'text-brand hover:bg-brand-soft'
                                                            : 'text-muted-foreground hover:bg-hover hover:text-foreground',
                                                    )}
                                                    onClick={() => handleToggleAttach(file.path, ownerSessionId)}
                                                >
                                                    <Paperclip className="size-3" aria-hidden="true" />
                                                    <span>{attached ? t('files.detach') : t('files.attach')}</span>
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="unstyled"
                                                    size="none"
                                                    className="ml-auto inline-flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors hover:bg-destructive-soft hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
                                                    onClick={() => handleRequestDelete(file, ownerSessionId)}
                                                    aria-label={t('files.deleteFile').replace('{name}', fileName)}
                                                    title={t('files.delete')}
                                                >
                                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                                </Button>
                                            </div>
                                        </div>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>

            {/* Drag-and-drop overlay */}
            {isDraggingOver && (
                <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand/50 bg-brand-soft/90 px-4 text-center backdrop-blur-[2px]">
                    <Upload className="size-6 text-brand" aria-hidden="true" />
                    <span className="text-xs font-medium text-brand">{t('files.dropHint')}</span>
                </div>
            )}

            {/* Delete confirmation dialog */}
            <Dialog open={Boolean(activePendingDelete)} onOpenChange={(open) => { if (!open && !isDeleting) setPendingDelete(null); }}>
                <DialogContent showCloseButton={!isDeleting} className="sm:max-w-[400px]">
                    <DialogHeader>
                        <DialogTitle>{t('common.confirmDeleteTitle')}</DialogTitle>
                        <DialogDescription>
                            {activePendingDelete
                                ? t('files.confirmDelete').replace('{name}', getFileName(activePendingDelete.file.path))
                                : ''}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="cursor-pointer rounded-lg border border-input bg-card px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
                            onClick={() => setPendingDelete(null)}
                            disabled={isDeleting}
                        >
                            {t('common.cancel')}
                        </Button>
                        <Button
                            type="button"
                            variant="unstyled"
                            size="none"
                            className="cursor-pointer rounded-lg border-0 bg-destructive px-3.5 py-1.5 text-xs font-medium text-brand-foreground transition-colors hover:bg-destructive/90 disabled:opacity-50"
                            onClick={() => void handleConfirmDelete()}
                            disabled={isDeleting}
                        >
                            {isDeleting ? t('files.deleting') : t('common.delete')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );

    if (embedded) {
        return (
            <div
                className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--frame-surface)]"
                onDragEnter={handleDragEnter}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
            >
                {bodyContent}
            </div>
        );
    }

    return (
        <aside
            aria-label={t('files.title')}
            className={cn(
                'relative m-0 flex max-w-none min-w-[300px] flex-auto flex-col overflow-hidden border-0 border-l border-border bg-[var(--frame-surface)]',
                'max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-sticky max-[1100px]:w-[min(var(--tool-panel-width),calc(100%-12px))] max-[1100px]:min-w-0 max-[1100px]:shadow-drawer-right max-[720px]:w-full',
            )}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            {bodyContent}
        </aside>
    );
};

export default WorkspaceFilesDrawer;
