import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MARKDOWN_DOCUMENT } from '../markdown-styles';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, ExternalLink, Maximize2, Minimize2, Move, RotateCcw, X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { NARROW_QUERY, useMediaQuery } from '../../hooks/useMediaQuery';
import { useLanguage } from '../../context/LanguageContext';
import { usePreview } from '../../context/PreviewContext';
import { resolveWorkspaceAssetUrl } from '../../utils/resolveInternalUrl';
import ErrorBoundary from './ErrorBoundary';

import { refreshDashboardViaRuntime } from '../../api/runtime-client';
import { dashboardBridgeTarget, handleDashboardMessage } from './dashboardBridge';

const SUPPORTED_MESSAGE_TYPES = new Set(['drill_down', 'navigate_back']);
const MARKDOWN_TYPES = new Set(['md', 'markdown']);
const CSV_TYPES = new Set(['csv']);
const TEXT_TYPES = new Set(['json', 'txt', 'log']);
const IMAGE_TYPES = new Set(['gif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);
const BASE_IFRAME_WIDTH = 1440;
const MIN_MODAL_WIDTH = 520;
const MIN_MODAL_HEIGHT = 360;

interface PreviewRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

// The real window size; 1024x768 is only a stand-in when nothing was measured (e.g. jsdom).
const viewportSize = () => ({
    width: Math.max(document.documentElement?.clientWidth || 0, window.innerWidth || 0) || 1024,
    height: Math.max(document.documentElement?.clientHeight || 0, window.innerHeight || 0) || 768,
});

const initialPreviewRect = (): PreviewRect => {
    const vp = viewportSize();
    const width = clamp(Math.round(vp.width * 0.78), MIN_MODAL_WIDTH, Math.max(MIN_MODAL_WIDTH, vp.width - 64));
    const height = clamp(Math.round(vp.height * 0.84), MIN_MODAL_HEIGHT, Math.max(MIN_MODAL_HEIGHT, vp.height - 64));
    return {
        left: Math.max(16, Math.round((vp.width - width) / 2)),
        top: Math.max(16, Math.round((vp.height - height) / 2)),
        width,
        height,
    };
};

const expandedPreviewRect = (): PreviewRect => {
    const vp = viewportSize();
    const width = Math.max(MIN_MODAL_WIDTH, vp.width - 32);
    const height = Math.max(MIN_MODAL_HEIGHT, vp.height - 32);
    return {
        left: Math.max(16, Math.round((vp.width - width) / 2)),
        top: Math.max(16, Math.round((vp.height - height) / 2)),
        width,
        height,
    };
};

function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;

    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const next = text[index + 1];
        if (character === '"' && quoted && next === '"') {
            cell += '"';
            index += 1;
        } else if (character === '"') {
            quoted = !quoted;
        } else if (character === ',' && !quoted) {
            row.push(cell);
            cell = '';
        } else if ((character === '\n' || character === '\r') && !quoted) {
            if (character === '\r' && next === '\n') index += 1;
            row.push(cell);
            if (row.some((item) => item.length > 0)) rows.push(row);
            row = [];
            cell = '';
        } else {
            cell += character;
        }
    }
    if (cell || row.length > 0) {
        row.push(cell);
        if (row.some((item) => item.length > 0)) rows.push(row);
    }
    return rows;
}

function rewriteHtmlAssets(html: string, sourceUrl: string): string {
    if (typeof DOMParser === 'undefined') return html;
    const document = new DOMParser().parseFromString(html, 'text/html');
    document.querySelectorAll<HTMLElement>('[src], [href]').forEach((element) => {
        for (const attribute of ['src', 'href']) {
            const value = element.getAttribute(attribute);
            if (!value || value.startsWith('#') || /^(data|blob|https?:|mailto|tel|javascript):/i.test(value)) continue;
            element.setAttribute(attribute, resolveWorkspaceAssetUrl(value, sourceUrl));
        }
    });
    document.querySelector('base')?.remove();

    const navigationGuard = document.createElement('script');
    navigationGuard.textContent = [
        'document.addEventListener("click", (event) => {',
        '    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;',
        '    const href = link?.getAttribute("href") || "";',
        '    if (!href.startsWith("#")) return;',
        '    event.preventDefault();',
        '    event.stopPropagation();',
        '    document.getElementById(href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });',
        '});',
        'document.addEventListener("keydown", (event) => {',
        '    if (event.key !== "Escape" || event.defaultPrevented) return;',
        '    window.parent?.postMessage({ type: "preview_escape" }, "*");',
        '});',
    ].join("\n");
    document.body.appendChild(navigationGuard);
    return `<!doctype html>${document.documentElement.outerHTML}`;
}
/** A clean sheet inside the preview body, for Markdown, CSV and text. */
const SHEET = 'box-border min-h-full bg-background px-8 pt-7 pb-12';
/** Bordered table cells with a tinted header row. */
const CELLS = '[&_td]:border [&_td]:border-border [&_td]:px-[11px] [&_td]:py-[9px] [&_td]:text-left [&_td]:align-top [&_th]:border [&_th]:border-border [&_th]:bg-paper [&_th]:px-[11px] [&_th]:py-[9px] [&_th]:text-left [&_th]:align-top [&_th]:font-bold [&_th]:text-foreground';
const STATE = 'grid min-h-full place-items-center p-7 text-center text-ui-md text-body';

type PreviewError =
    | { kind: 'http'; status: number }
    | { kind: 'contentType' }
    | { kind: 'network'; message: string }
    | { kind: 'image' };

interface PreviewBodyProps {
    url: string;
    title: string;
    fileContent: string;
    loading: boolean;
    loadError: PreviewError | null;
    retryCount: number;
    isImage: boolean;
    isHtml: boolean;
    isMarkdown: boolean;
    isCsv: boolean;
    isText: boolean;
    iframeRef: React.RefObject<HTMLIFrameElement | null>;
    iframeWidth: number;
    iframeHeight: number;
    iframeScale: number;
    isInteracting: boolean;
    onRetry: () => void;
    onImageError: () => void;
    t: (key: string) => string;
}

const PreviewBody: React.FC<PreviewBodyProps> = ({
    url,
    title,
    fileContent,
    loading,
    loadError,
    retryCount,
    isImage,
    isHtml,
    isMarkdown,
    isCsv,
    isText,
    iframeRef,
    iframeWidth,
    iframeHeight,
    iframeScale,
    isInteracting,
    onRetry,
    onImageError,
    t,
}) => {
    const htmlContent = useMemo(() => (isHtml && url ? rewriteHtmlAssets(fileContent, url) : ''), [fileContent, isHtml, url]);

    if (loading) {
        return <div className={STATE} role="status">{t('preview.loading')}</div>;
    }

    if (loadError) {
        let message = t('preview.loadError');
        let detail = '';
        if (loadError.kind === 'http') {
            message = t('preview.errorHttp').replace('{status}', `HTTP ${loadError.status}`);
        } else if (loadError.kind === 'contentType') {
            message = t('preview.errorContentTypeMismatch');
        } else if (loadError.kind === 'image') {
            message = t('preview.errorImage');
        } else if (loadError.kind === 'network') {
            message = t('preview.errorNetwork');
            detail = loadError.message;
        }

        return (
            <div className="grid min-h-full w-full place-items-center p-6">
                <Alert variant="destructive" aria-live="assertive" className="w-full max-w-md border-destructive/30 bg-background p-5 shadow-sm">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                    <AlertTitle className="text-ui-md font-semibold">{t('preview.loadError')}</AlertTitle>
                    <AlertDescription className="mt-1.5 space-y-3 text-body">
                        <p className="m-0 text-ui-xs leading-relaxed">{message}</p>
                        {detail && (
                            <p
                                className="m-0 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-xs break-words text-destructive"
                                aria-label={t('errorBoundary.details')}
                            >
                                {detail}
                            </p>
                        )}
                        <div className="pt-0.5">
                            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                                <RotateCcw className="size-3.5" aria-hidden="true" />
                                <span>{t('preview.retry')}</span>
                            </Button>
                        </div>
                    </AlertDescription>
                </Alert>
            </div>
        );
    }

    if (isImage) {
        return (
            <img
                key={retryCount}
                className="block max-h-full max-w-full bg-background object-contain shadow-float"
                src={url}
                alt={title || t('preview.file')}
                onError={onImageError}
            />
        );
    }

    if (isHtml) {
        return (
            <div
                className={cn('absolute top-0 left-0 origin-top-left', isInteracting && 'pointer-events-none')}
                style={{ width: iframeWidth, height: iframeHeight, transform: `scale(${iframeScale})` }}
            >
                <iframe ref={iframeRef} srcDoc={htmlContent} title={title || t('preview.title')} className="block border-0 bg-background" sandbox="allow-scripts allow-downloads allow-forms allow-popups" style={{ width: iframeWidth, height: iframeHeight }} />
            </div>
        );
    }

    if (isMarkdown) {
        return (
            <article className={cn(SHEET, CELLS, 'mx-auto max-w-[1000px] leading-[1.72] text-foreground [&_img]:mx-auto [&_img]:my-[18px] [&_img]:block [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-md [&_img]:border [&_img]:border-border [&_table]:w-full [&_table]:border-collapse [&_table]:text-ui-xs', MARKDOWN_DOCUMENT)}>
                <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                        img: ({ src, alt, ...props }) => <img src={resolveWorkspaceAssetUrl(src, url || undefined)} alt={alt || ''} loading="lazy" {...props} />,
                        a: ({ href, children, ...props }) => <a href={resolveWorkspaceAssetUrl(href, url || undefined)} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>,
                    }}
                >
                    {fileContent}
                </ReactMarkdown>
            </article>
        );
    }

    if (isCsv) {
        const rows = parseCsv(fileContent);
        const headers = rows[0] || [];
        return (
            <div
                tabIndex={0}
                role="region"
                aria-label={t('preview.csvRegion')}
                className={cn(SHEET, 'overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand')}
            >
                <table className={cn(CELLS, 'w-full min-w-[640px] border-collapse bg-background text-ui-xs')}>
                    <thead><tr>{headers.map((header, index) => <th key={index}>{header || t('preview.csvColumn').replace('{number}', String(index + 1))}</th>)}</tr></thead>
                    <tbody>{rows.slice(1, 201).map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, columnIndex) => <td key={columnIndex}>{row[columnIndex] || ''}</td>)}</tr>)}</tbody>
                </table>
                {rows.length > 201 && <div className="pt-3 text-xs text-muted-foreground">{t('preview.csvLimit')}</div>}
            </div>
        );
    }

    if (isText) {
        return (
            <pre
                tabIndex={0}
                role="region"
                aria-label={t('preview.textRegion')}
                className={cn(SHEET, 'm-0 overflow-auto font-mono text-ui-xs leading-[1.65] break-words whitespace-pre-wrap text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand')}
            >
                {fileContent}
            </pre>
        );
    }

    return <div className={STATE} role="status">{t('preview.unsupported')}</div>;
};

const GlobalPreviewModal: React.FC = () => {
    const { isOpen, url, title, fileType, closePreview, emitPreviewMessage } = usePreview();
    const { t } = useLanguage();
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [bodyElement, setBodyElement] = useState<HTMLDivElement | null>(null);
    const dragRef = useRef<{ mode: 'move' | 'resize'; startX: number; startY: number; rect: PreviewRect } | null>(null);
    const userAdjustedRef = useRef(false);
    const [rect, setRect] = useState<PreviewRect>(() => initialPreviewRect());
    const [bodySize, setBodySize] = useState({ width: 0, height: 0 });
    const [fileContent, setFileContent] = useState('');
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<PreviewError | null>(null);
    const [retryCount, setRetryCount] = useState(0);
    // While the window is dragged or resized, a full-screen layer carries the cursor and keeps the iframe from taking the pointer.
    const [interaction, setInteraction] = useState<'move' | 'resize' | null>(null);
    // A narrow window shows the preview full screen, ignoring the dragged position and size.
    const narrow = useMediaQuery(NARROW_QUERY);

    const normalizedType = fileType.toLowerCase();
    const isHtml = normalizedType === 'html' || normalizedType === 'htm';
    const isMarkdown = MARKDOWN_TYPES.has(normalizedType);
    const isCsv = CSV_TYPES.has(normalizedType);
    const isText = TEXT_TYPES.has(normalizedType);
    const isImage = IMAGE_TYPES.has(normalizedType);
    const needsTextFetch = isHtml || isMarkdown || isCsv || isText;

    useEffect(() => {
        if (!isOpen) return;
        userAdjustedRef.current = false;
        setRect(initialPreviewRect());
        setLoadError(null);
        setRetryCount(0);
    }, [isOpen, url]);

    useEffect(() => {
        if (!isOpen || !url || !needsTextFetch) {
            setFileContent('');
            if (!isImage) setLoadError(null);
            setLoading(false);
            return undefined;
        }

        const controller = new AbortController();
        setLoading(true);
        setLoadError(null);
        fetch(url, { signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) {
                    const err = new Error(`HTTP ${response.status}`);
                    (err as Error & { status?: number }).status = response.status;
                    throw err;
                }
                const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() || '';
                // A missing preview route commonly falls through to the SPA and
                // returns index.html. Never feed that HTML shell to a CSV,
                // Markdown, JSON, or text renderer based only on the filename.
                if (!isHtml && contentType === 'text/html') throw new Error('PREVIEW_CONTENT_TYPE_MISMATCH');
                return response.text();
            })
            .then((text) => setFileContent(text))
            .catch((error: unknown) => {
                if (error instanceof DOMException && error.name === 'AbortError') return;
                if (error instanceof Error) {
                    if (error.message === 'PREVIEW_CONTENT_TYPE_MISMATCH') {
                        setLoadError({ kind: 'contentType' });
                        return;
                    }
                    const status = (error as Error & { status?: number }).status;
                    if (typeof status === 'number') {
                        setLoadError({ kind: 'http', status });
                        return;
                    }
                    setLoadError({ kind: 'network', message: error.message });
                    return;
                }
                setLoadError({ kind: 'network', message: String(error ?? '') });
            })
            .finally(() => setLoading(false));
        return () => controller.abort();
    }, [isHtml, isImage, isOpen, needsTextFetch, retryCount, url]);

    // A live dashboard the app generated can ask for a refresh; its nonce ties the page to this file.
    const dashboardTarget = useMemo(() => (isHtml && url && fileContent ? dashboardBridgeTarget(fileContent, url) : null), [fileContent, isHtml, url]);

    useEffect(() => {
        if (!isOpen || !url) return undefined;
        const handleMessage = (event: MessageEvent) => {
            const frame = iframeRef.current?.contentWindow;
            if (!frame || event.source !== frame) return;
            const data = event.data;
            if (!data || typeof data !== 'object' || Array.isArray(data)) return;
            if (dashboardTarget && typeof data.kind === 'string' && data.kind.startsWith('dashboard.')) {
                void handleDashboardMessage(dashboardTarget, data, (message) => frame.postMessage(message, '*'), refreshDashboardViaRuntime);
                return;
            }
            if (data.type === 'preview_escape') {
                closePreview();
                return;
            }
            if (typeof data.type === 'string' && SUPPORTED_MESSAGE_TYPES.has(data.type)) {
                if (dashboardTarget && data.nonce !== dashboardTarget.nonce) return;
                emitPreviewMessage(data);
            }
        };
        window.addEventListener('message', handleMessage);
        return () => {
            window.removeEventListener('message', handleMessage);
        };
    }, [closePreview, dashboardTarget, emitPreviewMessage, isOpen, url]);

    const dialogOpen = isOpen && Boolean(url);

    useEffect(() => {
        if (!dialogOpen || !bodyElement) {
            setBodySize((current) => (current.width === 0 && current.height === 0 ? current : { width: 0, height: 0 }));
            return undefined;
        }
        const observer = new ResizeObserver(([entry]) => {
            if (!entry) return;
            const { width, height } = entry.contentRect;
            setBodySize((current) => (current.width === width && current.height === height ? current : { width, height }));
        });
        observer.observe(bodyElement);
        return () => observer.disconnect();
    }, [bodyElement, dialogOpen]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const handleWindowResize = () => {
            if (window.innerWidth < 320 || window.innerHeight < 320) return;
            if (!userAdjustedRef.current) {
                setRect(initialPreviewRect());
                return;
            }
            const vp = viewportSize();
            setRect((current) => {
                const width = Math.min(current.width, Math.max(MIN_MODAL_WIDTH, vp.width - 32));
                const height = Math.min(current.height, Math.max(MIN_MODAL_HEIGHT, vp.height - 32));
                return {
                    width,
                    height,
                    left: clamp(current.left, 16, Math.max(16, vp.width - width - 16)),
                    top: clamp(current.top, 16, Math.max(16, vp.height - height - 16)),
                };
            });
        };
        window.addEventListener('resize', handleWindowResize);
        return () => window.removeEventListener('resize', handleWindowResize);
    }, [isOpen]);

    const isActiveDocument = isHtml || normalizedType === 'svg' || normalizedType === 'xhtml' || normalizedType === 'xml';

    const handleOpenExternal = () => {
        if (!url) return;
        if (isActiveDocument) {
            const link = document.createElement('a');
            link.href = url;
            const trimmedTitle = title.trim();
            link.download = trimmedTitle
                ? (trimmedTitle.includes('.') || !normalizedType ? trimmedTitle : `${trimmedTitle}.${normalizedType}`)
                : `download.${normalizedType || 'html'}`;
            link.rel = 'noopener noreferrer';
            document.body.appendChild(link);
            link.click();
            link.remove();
            return;
        }
        window.open(url, '_blank', 'noopener,noreferrer');
    };

    const handlePointerMove = useCallback((event: PointerEvent) => {
        const dragState = dragRef.current;
        if (!dragState) return;
        const vp = viewportSize();
        const deltaX = event.clientX - dragState.startX;
        const deltaY = event.clientY - dragState.startY;
        if (dragState.mode === 'move') {
            setRect({
                ...dragState.rect,
                left: clamp(dragState.rect.left + deltaX, 8, Math.max(8, vp.width - dragState.rect.width - 8)),
                top: clamp(dragState.rect.top + deltaY, 8, Math.max(8, vp.height - dragState.rect.height - 8)),
            });
            return;
        }
        setRect({
            ...dragState.rect,
            width: clamp(dragState.rect.width + deltaX, MIN_MODAL_WIDTH, Math.max(MIN_MODAL_WIDTH, vp.width - dragState.rect.left - 8)),
            height: clamp(dragState.rect.height + deltaY, MIN_MODAL_HEIGHT, Math.max(MIN_MODAL_HEIGHT, vp.height - dragState.rect.top - 8)),
        });
    }, []);

    const stopPointerInteraction = useCallback(() => {
        dragRef.current = null;
        setInteraction(null);
        window.removeEventListener('pointermove', handlePointerMove);
    }, [handlePointerMove]);

    const startPointerInteraction = (mode: 'move' | 'resize', event: React.PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        userAdjustedRef.current = true;
        dragRef.current = { mode, startX: event.clientX, startY: event.clientY, rect };
        setInteraction(mode);
        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', stopPointerInteraction, { once: true });
        window.addEventListener('pointercancel', stopPointerInteraction, { once: true });
    };

    const handleCenterWindow = useCallback(() => {
        userAdjustedRef.current = true;
        const vp = viewportSize();
        setRect((current) => ({
            ...current,
            left: Math.max(16, Math.round((vp.width - current.width) / 2)),
            top: Math.max(16, Math.round((vp.height - current.height) / 2)),
        }));
    }, []);

    const handleMoveKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
        event.preventDefault();
        userAdjustedRef.current = true;
        const vp = viewportSize();
        setRect((current) => {
            if (event.key === 'Home') {
                return {
                    ...current,
                    left: Math.max(16, Math.round((vp.width - current.width) / 2)),
                    top: Math.max(16, Math.round((vp.height - current.height) / 2)),
                };
            }
            const step = event.shiftKey ? 100 : 40;
            const maxLeft = Math.max(8, vp.width - current.width - 8);
            const maxTop = Math.max(8, vp.height - current.height - 8);
            const leftDelta = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
            const topDelta = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
            return {
                ...current,
                left: clamp(current.left + leftDelta, 8, maxLeft),
                top: clamp(current.top + topDelta, 8, maxTop),
            };
        });
    };

    const maxRect = expandedPreviewRect();
    const isExpanded = Math.abs(rect.width - maxRect.width) <= 2 && Math.abs(rect.height - maxRect.height) <= 2;

    const handleToggleExpand = useCallback(() => {
        userAdjustedRef.current = true;
        setRect((current) => {
            const expanded = expandedPreviewRect();
            const alreadyExpanded = Math.abs(current.width - expanded.width) <= 2 && Math.abs(current.height - expanded.height) <= 2;
            return alreadyExpanded ? initialPreviewRect() : expanded;
        });
    }, []);

    const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        userAdjustedRef.current = true;
        const vp = viewportSize();
        setRect((current) => {
            const maxWidth = Math.max(MIN_MODAL_WIDTH, vp.width - current.left - 8);
            const maxHeight = Math.max(MIN_MODAL_HEIGHT, vp.height - current.top - 8);
            if (event.key === 'Home') {
                return { ...current, width: MIN_MODAL_WIDTH, height: MIN_MODAL_HEIGHT };
            }
            if (event.key === 'End') {
                return { ...current, width: maxWidth, height: maxHeight };
            }
            const step = event.shiftKey ? 100 : 40;
            const widthDelta = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
            const heightDelta = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
            return {
                ...current,
                width: clamp(current.width + widthDelta, MIN_MODAL_WIDTH, maxWidth),
                height: clamp(current.height + heightDelta, MIN_MODAL_HEIGHT, maxHeight),
            };
        });
    };

    const iframeScale = bodySize.width > 0 ? Math.min(1, bodySize.width / BASE_IFRAME_WIDTH) : 1;
    const iframeWidth = iframeScale < 1 ? BASE_IFRAME_WIDTH : Math.max(bodySize.width, BASE_IFRAME_WIDTH);
    const iframeHeight = bodySize.height > 0 ? bodySize.height / iframeScale : rect.height;

    const handleRetry = useCallback(() => {
        setLoadError(null);
        setRetryCount((count) => count + 1);
    }, []);

    const handleImageError = useCallback(() => {
        setLoadError({ kind: 'image' });
    }, []);

    const ICON_BUTTON = 'inline-flex size-[34px] items-center justify-center rounded-lg border border-transparent bg-transparent text-body transition-[background-color,border-color,color,transform] hover:border-border hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.96]';

    return (
        <Dialog
            open={dialogOpen}
            onOpenChange={(open) => { if (!open) closePreview(); }}
            modal={true}
        >
            <DialogContent
                aria-modal="true"
                showCloseButton={false}
                overlayClassName="z-preview bg-overlay-subtle backdrop-blur-[3px] supports-backdrop-filter:backdrop-blur-[3px] motion-reduce:animate-none"
                className={cn(
                    'fixed z-preview-content flex max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden border border-border bg-background p-0 text-foreground shadow-modal ring-0 outline-none motion-reduce:animate-none sm:max-w-none',
                    narrow ? 'inset-0 top-0 left-0 h-screen w-screen rounded-none' : 'top-0 left-0 min-h-[420px] rounded-xl',
                )}
                style={narrow ? undefined : { width: rect.width, height: rect.height, left: rect.left, top: rect.top }}
            >
                <header
                    className="flex min-h-14 cursor-move touch-none items-center justify-between gap-4 border-b border-border bg-paper py-2.5 pr-2.5 pl-3.5 select-none min-[721px]:min-h-[58px] min-[721px]:py-3 min-[721px]:pr-3.5 min-[721px]:pl-[18px]"
                    onPointerDown={(event) => { if (!narrow) startPointerInteraction('move', event); }}
                >
                    <div className="flex min-w-0 flex-col gap-1">
                        <DialogTitle className="max-w-[calc(100vw-172px)] truncate text-base leading-snug font-extrabold text-foreground min-[721px]:max-w-[62vw]">
                            {title || t('preview.title')}
                        </DialogTitle>
                        <div className="text-xs font-bold text-muted-foreground uppercase">{normalizedType || t('preview.file')}</div>
                    </div>
                    <div className="flex flex-none cursor-default items-center gap-1.5" onPointerDown={(event) => event.stopPropagation()}>
                        {!narrow && (
                            <>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className={ICON_BUTTON}
                                    onClick={handleCenterWindow}
                                    onKeyDown={handleMoveKeyDown}
                                    aria-label={t('preview.move')}
                                    title={t('preview.move')}
                                    aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
                                >
                                    <Move className="size-[17px]" aria-hidden="true" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="unstyled"
                                    size="none"
                                    className={ICON_BUTTON}
                                    onClick={handleToggleExpand}
                                    aria-label={isExpanded ? t('preview.restoreSize') : t('preview.expand')}
                                    title={isExpanded ? t('preview.restoreSize') : t('preview.expand')}
                                    aria-pressed={isExpanded}
                                >
                                    {isExpanded ? <Minimize2 className="size-[17px]" aria-hidden="true" /> : <Maximize2 className="size-[17px]" aria-hidden="true" />}
                                </Button>
                            </>
                        )}
                        <Button type="button" variant="unstyled" size="none" className={ICON_BUTTON} onClick={handleOpenExternal} aria-label={t('preview.openExternal')} title={t('preview.openExternal')}><ExternalLink className="size-[18px]" aria-hidden="true" /></Button>
                        <Button type="button" variant="unstyled" size="none" className={ICON_BUTTON} onClick={closePreview} aria-label={t('preview.close')} title={t('preview.close')}><X className="size-[19px]" strokeWidth={2} aria-hidden="true" /></Button>
                    </div>
                </header>
                <div
                    ref={setBodyElement}
                    tabIndex={0}
                    role="region"
                    aria-label={t('preview.contentRegion')}
                    className={cn(
                        'relative min-h-0 flex-1 overflow-auto bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                        isImage && !loadError && 'grid place-items-center p-6',
                    )}
                >
                    {url && (
                        <ErrorBoundary level="modal" resetKeys={[url, fileType, retryCount]} onReset={handleRetry}>
                            <PreviewBody
                                url={url}
                                title={title}
                                fileContent={fileContent}
                                loading={loading}
                                loadError={loadError}
                                retryCount={retryCount}
                                isImage={isImage}
                                isHtml={isHtml}
                                isMarkdown={isMarkdown}
                                isCsv={isCsv}
                                isText={isText}
                                iframeRef={iframeRef}
                                iframeWidth={iframeWidth}
                                iframeHeight={iframeHeight}
                                iframeScale={iframeScale}
                                isInteracting={interaction !== null}
                                onRetry={handleRetry}
                                onImageError={handleImageError}
                                t={t}
                            />
                        </ErrorBoundary>
                    )}
                </div>
                {!narrow && (
                    <Button
                        type="button"
                        variant="unstyled"
                        size="none"
                        className="absolute right-0 bottom-0 size-6 min-h-6 min-w-6 cursor-nwse-resize touch-none border-0 bg-transparent p-0 after:absolute after:right-1.5 after:bottom-1.5 after:size-2.5 after:border-r-2 after:border-b-2 after:border-body/52 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                        aria-label={t('preview.resize')}
                        title={t('preview.resize')}
                        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
                        onPointerDown={(event) => startPointerInteraction('resize', event)}
                        onKeyDown={handleResizeKeyDown}
                    />
                )}
                {interaction && <div className={cn('pointer-events-auto fixed inset-0 z-preview-controls select-none', interaction === 'move' ? 'cursor-grabbing' : 'cursor-nwse-resize')} aria-hidden="true" />}
            </DialogContent>
        </Dialog>
    );
};

export default GlobalPreviewModal;