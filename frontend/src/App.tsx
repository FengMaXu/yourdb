import React, { useEffect, useState, useCallback, useRef } from 'react';
import { AlertTriangle, PanelLeft, RotateCcw } from 'lucide-react';
import Sidebar from './components/Sidebar';
import ChatArea from './components/ChatArea';
import type { ToolData, ToolPanelFocusTarget } from './components/ToolPanel';
import WorkspaceInspector, {
  type KnowledgeInspectorTarget,
  type WorkspaceInspectorMode,
  type WorkspaceInspectorTab,
} from './components/WorkspaceInspector';
import SettingsPanel from './components/SettingsPanel';
import { CHAT_VIEW, type WorkspaceView } from './components/workspace-view';
import { SetupPrompt } from './components/ModelSetupPrompt';
import type { SetupDrawerStep } from './components/QuickSetupDrawer';
import type { KnowledgeFile } from './api/client';
import { ReadinessProvider, useReadiness } from './hooks/useReadiness';
import type { SettingsSection } from './components/SettingsPanel';
import { SessionProvider, useSession } from './hooks/useSession';
import { NARROW_QUERY, useMediaQuery } from './hooks/useMediaQuery';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { useDocumentTitle } from './hooks/useDocumentTitle';
import { useLanguage } from './context/LanguageContext';
import { PreviewProvider } from './context/PreviewContext';
import { getConfigViaRuntime } from './api/runtime-client';
import LoginView from './components/LoginView';
import GlobalPreviewModal from './components/common/GlobalPreviewModal';
import ErrorBoundary from './components/common/ErrorBoundary';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Toaster } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import { SkipLink } from './components/SkipLink';

type StartupState = 'checking' | 'ready' | 'error';

const INSPECTOR_OVERLAY_QUERY = '(max-width: 1100px)';

interface AppShellProps {
  startupState: StartupState;
  startupError: string | null;
  onRetryStartup: () => void;
  /** Bumped when a chat is refused for lack of a model. */
  modelMissingSignal: number;
  onModelMissing: () => void;
}

const TOOL_PANEL_MIN_WIDTH = 300;
const DEFAULT_CHAT_RATIO = 0.64;
const CHAT_PANEL_MIN_WIDTH = 560;
// Hovering the collapsed rail peeks the full sidebar, pushing the page right; short delays keep a passing pointer from flickering it.
const SIDEBAR_PEEK_OPEN_DELAY = 80;
const SIDEBAR_PEEK_CLOSE_DELAY = 180;

/** The full-window screen shown while the app starts or when it could not. */
const APP_LOADING = 'grid min-h-screen place-items-center bg-paper font-semibold tracking-[0.02em] text-body';

export function getWorkspaceViewTitle(view: WorkspaceView, t: (key: string) => string): string {
  switch (view.kind) {
    case 'chat':
      return t('sidebar.chat');
    case 'settings':
      return `${t(`settings.${view.section}`)} - ${t('sidebar.settings')}`;
  }
}

/** The "N steps left" strip; it also re-checks setup on the way back from settings, which save without notifying the shell. */
const SetupBanner: React.FC<{
  isChatView: boolean;
  hidden: boolean;
  onStartSetup: (step: SetupDrawerStep) => void;
}> = ({ isChatView, hidden, onStartSetup }) => {
  const readiness = useReadiness();
  const { currentTask, currentSession, currentTranscript } = useSession();
  const readyRef = useRef(readiness.ready);
  readyRef.current = readiness.ready;
  const { recheck } = readiness;
  useEffect(() => {
    if (isChatView && !readyRef.current) recheck();
  }, [isChatView, recheck]);
  // Hide the top strip on an empty chat session where SetupChecklist is already visible.
  const checklistVisible = isChatView && Boolean(currentTask && currentSession) && currentTranscript.length === 0;
  if (hidden || checklistVisible || readiness.remaining === 0) return null;
  const next = readiness.model === 'missing' ? 'model' : 'database';
  return <SetupPrompt remaining={readiness.remaining} next={next} onConfigure={() => onStartSetup(next)} />;
};

const AppShell: React.FC<AppShellProps> = ({ startupState, startupError, onRetryStartup, modelMissingSignal, onModelMissing }) => {
  const { t } = useLanguage();
  const [tools, setTools] = useState<ToolData[]>([]);
  const [inspectorMode, setInspectorMode] = useState<WorkspaceInspectorMode>('closed');
  const [setupStep, setSetupStep] = useState<SetupDrawerStep>('model');
  const [knowledgeTarget, setKnowledgeTarget] = useState<KnowledgeInspectorTarget | null>(null);
  const knowledgeSeqRef = useRef(0);
  const inspectorGuardRef = useRef<((proceed: () => void) => void) | null>(null);
  const isInspectorOpen = inspectorMode !== 'closed';
  const isFilesDrawerOpen = inspectorMode === 'files';
  const isToolPanelOpen = isInspectorOpen && inspectorMode !== 'files';
  const [toolFocusTarget, setToolFocusTarget] = useState<ToolPanelFocusTarget | null>(null);
  const toolFocusSeqRef = useRef(0);
  // The sidebar follows the right-hand inspector (closed while it is open, open otherwise).
  // A manual toggle overrides that only until the inspector next opens or closes.
  const [sidebarOverride, setSidebarOverride] = useState<boolean | null>(null);
  // On a narrow window the full sidebar would squeeze the page, so it starts as the rail.
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const isInspectorOverlayQuery = useMediaQuery(INSPECTOR_OVERLAY_QUERY);
  const isInspectorOverlay = isNarrow || isInspectorOverlayQuery;
  const isSidebarOpen = sidebarOverride ?? (!isInspectorOpen && !isNarrow);
  const [isSidebarPeeking, setIsSidebarPeeking] = useState(false);
  const [activeView, setActiveView] = useState<WorkspaceView>(CHAT_VIEW);
  const activeViewRef = useRef<WorkspaceView>(activeView);
  activeViewRef.current = activeView;
  const inspectorModeRef = useRef<WorkspaceInspectorMode>(inspectorMode);
  inspectorModeRef.current = inspectorMode;
  useDocumentTitle(startupState === 'ready' ? getWorkspaceViewTitle(activeView, t) : undefined);
  const sidebarPeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSidebarHoveredRef = useRef(false);
  const isSidebarFocusedRef = useRef(false);
  const sidebarPeekDismissedRef = useRef(false);
  const pendingFocusRafRef = useRef<number | null>(null);
  const rightDrawerOpenerRef = useRef<HTMLElement | null>(null);
  const toolPanelToggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const filesDrawerToggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const mobileSidebarOpenerRef = useRef<HTMLButtonElement | null>(null);

  const previousToolsRef = useRef<ToolData[]>([]);
  const chatPanelShellRef = useRef<HTMLDivElement>(null);
  const chatMainPaneRef = useRef<HTMLDivElement>(null);
  const chatResizeStartRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const chatPaneRatioRef = useRef<number | null>(null);
  // While the chat pane is resized, a full-window layer carries the cursor and keeps text from being selected.
  const [isResizingChat, setIsResizingChat] = useState(false);
  const [chatPaneWidth, setChatPaneWidth] = useState<number | null>(null);

  const cancelPendingFocus = useCallback(() => {
    if (pendingFocusRafRef.current != null) {
      cancelAnimationFrame(pendingFocusRafRef.current);
      pendingFocusRafRef.current = null;
    }
  }, []);

  const scheduleFocus = useCallback((focusFn: () => void) => {
    cancelPendingFocus();
    pendingFocusRafRef.current = requestAnimationFrame(() => {
      pendingFocusRafRef.current = null;
      focusFn();
    });
  }, [cancelPendingFocus]);

  const isFocusableElement = (element: HTMLElement | null): element is HTMLElement => (
    Boolean(element && element.isConnected && !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true')
  );

  const captureRightDrawerOpener = useCallback(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    const isInsideRightDrawer = Boolean(
      chatPanelShellRef.current?.contains(active) && !chatMainPaneRef.current?.contains(active),
    );
    if (!isInsideRightDrawer) {
      rightDrawerOpenerRef.current = active;
    }
  }, []);

  const restoreRightDrawerFocus = useCallback((closedMode: WorkspaceInspectorTab) => {
    const opener = rightDrawerOpenerRef.current;
    rightDrawerOpenerRef.current = null;
    if (activeViewRef.current.kind !== 'chat') return;
    scheduleFocus(() => {
      if (activeViewRef.current.kind !== 'chat') return;
      if (inspectorModeRef.current !== 'closed') return;
      if (isFocusableElement(opener)) {
        opener.focus();
        return;
      }
      const fallbackButton = closedMode === 'files'
        ? filesDrawerToggleButtonRef.current
        : closedMode === 'trace' || closedMode === 'overview'
          ? toolPanelToggleButtonRef.current
          : null;
      if (isFocusableElement(fallbackButton)) {
        fallbackButton.focus();
        return;
      }
      chatMainPaneRef.current?.focus();
    });
  }, [scheduleFocus]);

  const scheduleSidebarPeek = useCallback((peek: boolean) => {
    if (sidebarPeekTimerRef.current) clearTimeout(sidebarPeekTimerRef.current);
    sidebarPeekTimerRef.current = setTimeout(() => {
      sidebarPeekTimerRef.current = null;
      setIsSidebarPeeking(peek);
    }, peek ? SIDEBAR_PEEK_OPEN_DELAY : SIDEBAR_PEEK_CLOSE_DELAY);
  }, []);

  const handleSidebarMouseEnter = useCallback(() => {
    isSidebarHoveredRef.current = true;
    if (isNarrow || sidebarPeekDismissedRef.current) return;
    scheduleSidebarPeek(true);
  }, [isNarrow, scheduleSidebarPeek]);

  const handleSidebarMouseLeave = useCallback(() => {
    isSidebarHoveredRef.current = false;
    if (isSidebarFocusedRef.current) return;
    sidebarPeekDismissedRef.current = false;
    scheduleSidebarPeek(false);
  }, [scheduleSidebarPeek]);

  const handleSidebarFocus = useCallback(() => {
    isSidebarFocusedRef.current = true;
    if (isNarrow || sidebarPeekDismissedRef.current) return;
    scheduleSidebarPeek(true);
  }, [isNarrow, scheduleSidebarPeek]);

  const handleSidebarBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    isSidebarFocusedRef.current = false;
    if (isSidebarHoveredRef.current) return;
    sidebarPeekDismissedRef.current = false;
    scheduleSidebarPeek(false);
  }, [scheduleSidebarPeek]);

  const closeMobileSidebar = useCallback(() => {
    if (!isNarrow) return;
    setSidebarOverride(false);
    scheduleFocus(() => {
      if (mobileSidebarOpenerRef.current?.isConnected) {
        mobileSidebarOpenerRef.current.focus();
      }
    });
  }, [isNarrow, scheduleFocus]);

  const toggleSidebarPinned = useCallback(() => {
    if (sidebarPeekTimerRef.current) clearTimeout(sidebarPeekTimerRef.current);
    sidebarPeekTimerRef.current = null;
    sidebarPeekDismissedRef.current = false;
    setIsSidebarPeeking(false);
    if (isNarrow && isSidebarOpen) {
      closeMobileSidebar();
      return;
    }
    setSidebarOverride(!isSidebarOpen);
  }, [closeMobileSidebar, isNarrow, isSidebarOpen]);

  useEffect(() => () => {
    if (sidebarPeekTimerRef.current) clearTimeout(sidebarPeekTimerRef.current);
    if (pendingFocusRafRef.current != null) cancelAnimationFrame(pendingFocusRafRef.current);
  }, []);

  const handleNavigate = useCallback((nextView: WorkspaceView) => {
    if (nextView.kind !== 'chat') {
      cancelPendingFocus();
    }
    setActiveView(nextView);
  }, [cancelPendingFocus]);

  const runWithInspectorGuard = useCallback((proceed: () => void) => {
    const guard = inspectorGuardRef.current;
    if (guard) {
      guard(proceed);
      return;
    }
    proceed();
  }, []);

  const openSettings = useCallback((section: SettingsSection) => {
    cancelPendingFocus();
    setActiveView({ kind: 'settings', section });
  }, [cancelPendingFocus]);

  const handleUpdateTools = useCallback((newTools: ToolData[]) => {
    setTools((prev) => (prev.length === 0 && newTools.length === 0 ? prev : newTools));
    previousToolsRef.current = newTools;
  }, []);

  const getAvailablePaneWidth = useCallback(() => {
    // Read the width the sidebar is settling to, not its mid-transition box.
    const sidebarWidth = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(isSidebarOpen ? '--sidebar-width' : '--sidebar-rail-width'),
    ) || (isSidebarOpen ? 184 : 64);
    const chromeAllowance = 40;
    return Math.max(
      CHAT_PANEL_MIN_WIDTH + TOOL_PANEL_MIN_WIDTH,
      window.innerWidth - sidebarWidth - chromeAllowance,
    );
  }, [isSidebarOpen]);

  const getMaxChatPaneWidth = useCallback(() => (
    Math.max(CHAT_PANEL_MIN_WIDTH, getAvailablePaneWidth() - TOOL_PANEL_MIN_WIDTH)
  ), [getAvailablePaneWidth]);

  const recordChatPaneWidth = useCallback((nextWidth: number) => {
    const available = Math.max(CHAT_PANEL_MIN_WIDTH, getMaxChatPaneWidth());
    const clamped = Math.min(available, Math.max(CHAT_PANEL_MIN_WIDTH, nextWidth));
    chatPaneRatioRef.current = clamped / available;
    setChatPaneWidth(clamped);
  }, [getMaxChatPaneWidth]);

  const openInspectorTab = useCallback((tab: WorkspaceInspectorTab) => {
    cancelPendingFocus();
    captureRightDrawerOpener();
    if (inspectorModeRef.current === 'closed') {
      recordChatPaneWidth(getAvailablePaneWidth() * DEFAULT_CHAT_RATIO);
      setSidebarOverride(null);
    }
    setInspectorMode(tab);
  }, [cancelPendingFocus, captureRightDrawerOpener, getAvailablePaneWidth, recordChatPaneWidth]);

  const closeInspector = useCallback(() => {
    const closingMode = inspectorModeRef.current;
    setSidebarOverride(null);
    setInspectorMode('closed');
    setToolFocusTarget(null);
    if (closingMode !== 'closed') {
      restoreRightDrawerFocus(closingMode);
    }
  }, [restoreRightDrawerFocus]);

  const requestCloseInspector = useCallback(() => {
    runWithInspectorGuard(closeInspector);
  }, [closeInspector, runWithInspectorGuard]);

  const openSetupInInspector = useCallback((step: SetupDrawerStep) => {
    runWithInspectorGuard(() => {
      setSetupStep(step);
      setToolFocusTarget(null);
      if (activeViewRef.current.kind !== 'chat') {
        setActiveView(CHAT_VIEW);
      }
      openInspectorTab('setup');
    });
  }, [openInspectorTab, runWithInspectorGuard]);

  const openKnowledgeInInspector = useCallback((file: KnowledgeFile, options?: { isNew?: boolean }) => {
    runWithInspectorGuard(() => {
      knowledgeSeqRef.current += 1;
      setKnowledgeTarget({
        file,
        initialEditing: Boolean(options?.isNew),
        seq: knowledgeSeqRef.current,
      });
      if (activeViewRef.current.kind !== 'chat') {
        setActiveView(CHAT_VIEW);
      }
      openInspectorTab('context');
    });
  }, [openInspectorTab, runWithInspectorGuard]);

  const openToolPanel = useCallback((target?: Omit<ToolPanelFocusTarget, 'seq'>) => {
    runWithInspectorGuard(() => {
      if (target) {
        toolFocusSeqRef.current += 1;
        setToolFocusTarget({ ...target, seq: toolFocusSeqRef.current });
      }
      // Clicking a tool row while the Trace tab is already open must not undo a manual sidebar toggle.
      if (inspectorModeRef.current === 'trace') return;
      openInspectorTab('trace');
    });
  }, [openInspectorTab, runWithInspectorGuard]);

  const toggleToolPanel = useCallback(() => {
    if (inspectorModeRef.current !== 'closed' && inspectorModeRef.current !== 'files') {
      requestCloseInspector();
      return;
    }
    runWithInspectorGuard(() => {
      openInspectorTab(tools.length > 0 ? 'trace' : 'overview');
    });
  }, [openInspectorTab, requestCloseInspector, runWithInspectorGuard, tools.length]);

  const toggleFilesDrawer = useCallback(() => {
    if (inspectorModeRef.current === 'files') {
      requestCloseInspector();
      return;
    }
    runWithInspectorGuard(() => {
      setToolFocusTarget(null);
      openInspectorTab('files');
    });
  }, [openInspectorTab, requestCloseInspector, runWithInspectorGuard]);

  useEffect(() => {
    const canDismissDesktopPeek = isSidebarPeeking && !isSidebarOpen && !isNarrow;
    const canCloseMobileSidebar = isNarrow && isSidebarOpen;
    const canCloseOverlayInspector = isInspectorOverlay && isInspectorOpen && activeView.kind === 'chat';
    if (!canDismissDesktopPeek && !canCloseMobileSidebar && !canCloseOverlayInspector) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isNarrow && isSidebarOpen) {
        event.preventDefault();
        closeMobileSidebar();
        return;
      }
      if (isInspectorOverlay && isInspectorOpen && activeViewRef.current.kind === 'chat') {
        if (event.target instanceof Element && event.target.closest('[role="dialog"]')) {
          return;
        }
        event.preventDefault();
        requestCloseInspector();
        return;
      }
      if (!isNarrow && !isSidebarOpen && isSidebarPeeking) {
        event.preventDefault();
        if (sidebarPeekTimerRef.current) clearTimeout(sidebarPeekTimerRef.current);
        sidebarPeekTimerRef.current = null;
        sidebarPeekDismissedRef.current = true;
        setIsSidebarPeeking(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeView.kind, closeMobileSidebar, isInspectorOpen, isInspectorOverlay, isNarrow, isSidebarOpen, isSidebarPeeking, requestCloseInspector]);

  const handleChatResizeStart = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const currentWidth = chatMainPaneRef.current?.getBoundingClientRect().width ?? CHAT_PANEL_MIN_WIDTH;
    chatResizeStartRef.current = {
      startX: event.clientX,
      startWidth: currentWidth,
    };
    setIsResizingChat(true);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!chatResizeStartRef.current) return;
      const { startX, startWidth } = chatResizeStartRef.current;
      const maxWidth = getMaxChatPaneWidth();
      const nextWidth = Math.min(
        maxWidth,
        Math.max(CHAT_PANEL_MIN_WIDTH, startWidth + (moveEvent.clientX - startX)),
      );
      recordChatPaneWidth(nextWidth);
    };

    const handleMouseUp = () => {
      chatResizeStartRef.current = null;
      setIsResizingChat(false);
      window.removeEventListener('mousemove', handleMouseMove);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp, { once: true });
  }, [getMaxChatPaneWidth, recordChatPaneWidth]);

  const handleChatResizeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const maxWidth = getMaxChatPaneWidth();
    setChatPaneWidth((current) => {
      const width = current ?? chatMainPaneRef.current?.getBoundingClientRect().width ?? CHAT_PANEL_MIN_WIDTH;
      let next: number;
      if (event.key === 'Home') next = CHAT_PANEL_MIN_WIDTH;
      else if (event.key === 'End') next = maxWidth;
      else {
        const delta = event.key === 'ArrowRight' ? 40 : -40;
        next = Math.min(maxWidth, Math.max(CHAT_PANEL_MIN_WIDTH, width + delta));
      }
      chatPaneRatioRef.current = next / Math.max(CHAT_PANEL_MIN_WIDTH, maxWidth);
      return next;
    });
  }, [getMaxChatPaneWidth]);

  useEffect(() => {
    if (chatPaneWidth == null) {
      return;
    }

    const handleResize = () => {
      const available = Math.max(CHAT_PANEL_MIN_WIDTH, getMaxChatPaneWidth());
      setChatPaneWidth((current) => {
        if (current == null) return current;
        const ratio = chatPaneRatioRef.current ?? current / available;
        const next = Math.min(available, Math.max(CHAT_PANEL_MIN_WIDTH, ratio * available));
        chatPaneRatioRef.current = next / available;
        return next;
      });
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [chatPaneWidth, getMaxChatPaneWidth, isSidebarOpen]);

  if (startupState === 'checking') {
    return <div className={APP_LOADING}>{t('app.preparing')}</div>;
  }

  if (startupState === 'error') {
    return (
      <div className={APP_LOADING}>
        <div className="w-full max-w-md px-4 font-normal tracking-normal">
          <Alert variant="destructive" className="border-destructive/30 bg-white p-5 shadow-sm">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            <AlertTitle className="text-[15px] font-semibold">{t('app.startupErrorTitle')}</AlertTitle>
            <AlertDescription className="mt-1.5 space-y-3 text-body">
              <p className="m-0 text-[13px] leading-relaxed">{t('app.startupError')}</p>
              {startupError && (
                <p
                  className="m-0 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-[12px] break-words text-destructive"
                  aria-label={t('errorBoundary.details')}
                >
                  {startupError}
                </p>
              )}
              <div className="pt-0.5">
                <Button type="button" variant="default" size="sm" onClick={onRetryStartup}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span>{t('app.retry')}</span>
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      </div>
    );
  }

  return (
    <ReadinessProvider onOpenSettings={openSettings} modelMissingSignal={modelMissingSignal}>
    <SessionProvider>
      <div className="flex h-full min-h-0 w-full flex-col bg-transparent">
        <SkipLink href="#main-content">{t('accessibility.skipToContent')}</SkipLink>
        <SetupBanner
          isChatView={activeView.kind === 'chat'}
          hidden={activeView.kind === 'settings'}
          onStartSetup={openSetupInInspector}
        />

        {/* The framed workspace: inset on a wide window, edge to edge on a phone. */}
        <div className="relative m-3.5 flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-[var(--frame-surface)] p-0 shadow-[0_1px_2px_rgba(28,25,23,0.04),0_24px_48px_-32px_rgba(28,25,23,0.18)] max-[1100px]:m-2 max-[720px]:m-0 max-[720px]:rounded-none max-[720px]:border-0">
          {isNarrow && isSidebarOpen && (
            <div
              className="fixed inset-0 z-20 bg-black/20"
              aria-hidden="true"
              onClick={closeMobileSidebar}
            />
          )}
          {isNarrow && !isSidebarOpen && (
            <button
              ref={mobileSidebarOpenerRef}
              type="button"
              className="absolute top-3 left-3 z-10 inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
              onClick={() => setSidebarOverride(true)}
              aria-expanded={false}
              aria-controls="workspace-sidebar"
              title={t('sidebar.open')}
              aria-label={t('sidebar.open')}
            >
              <PanelLeft size={18} aria-hidden="true" />
            </button>
          )}
          <div
            hidden={isNarrow && !isSidebarOpen}
            className={cn(
              'relative z-20 flex min-w-0 flex-none self-stretch border-r border-border bg-[var(--frame-rail)] transition-[width] motion-reduce:transition-none',
              isSidebarOpen || isSidebarPeeking ? 'w-[var(--sidebar-width)]' : 'w-[var(--sidebar-rail-width)]',
              isSidebarOpen
                ? 'max-[720px]:absolute max-[720px]:inset-y-0 max-[720px]:left-0 max-[720px]:z-30 max-[720px]:w-[220px] max-[720px]:shadow-[18px_0_34px_-28px_rgba(28,25,23,0.64)]'
                : 'max-[720px]:hidden',
            )}
            // Tracked while open too, so the hover state is never stale when the sidebar auto-collapses.
            onMouseEnter={handleSidebarMouseEnter}
            onMouseLeave={handleSidebarMouseLeave}
            onFocus={handleSidebarFocus}
            onBlur={handleSidebarBlur}
          >
            <Sidebar
              activeView={activeView}
              onNavigate={handleNavigate}
              collapsed={!isSidebarOpen && !isSidebarPeeking}
              pinned={isSidebarOpen}
              onExpand={() => setSidebarOverride(true)}
              onTogglePinned={toggleSidebarPinned}
              onCloseMobile={closeMobileSidebar}
              onOpenKnowledge={openKnowledgeInInspector}
              activeKnowledgePath={inspectorMode === 'context' ? (knowledgeTarget?.file.path ?? null) : null}
            />
          </div>

          <main
            id="main-content"
            tabIndex={-1}
            className="flex min-h-0 min-w-0 flex-auto overflow-hidden focus:outline-none"
          >
            {/* The chat stays mounted behind settings pages so a running turn keeps streaming. */}
            <div
              ref={chatPanelShellRef}
              className="relative flex h-auto w-auto min-w-0 flex-auto items-stretch overflow-hidden rounded-none border-0 bg-[var(--frame-surface)] [&[hidden]]:hidden"
              hidden={activeView.kind !== 'chat'}
            >
              <div
                ref={chatMainPaneRef}
                tabIndex={-1}
                className="relative flex min-h-0 min-w-[560px] flex-auto overflow-hidden focus:outline-none max-[1100px]:min-w-0"
                style={!isInspectorOverlay && isInspectorOpen && chatPaneWidth ? { flex: `0 0 ${chatPaneWidth}px`, width: chatPaneWidth } : undefined}
              >
                {isInspectorOpen && !isInspectorOverlay && (
                  <div
                    className={cn(
                      'group/resize absolute top-[18px] right-0 z-[12] flex h-[calc(100%-36px)] w-4 cursor-ew-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                      'after:h-14 after:w-[3px] after:rounded-full after:bg-resize-handle after:opacity-0 after:transition-[opacity,background-color,transform] motion-reduce:after:transition-none',
                      'hover:after:scale-y-[1.08] hover:after:bg-resize-handle-active hover:after:opacity-100',
                      isResizingChat && 'after:scale-y-[1.08] after:bg-resize-handle-active after:opacity-100',
                    )}
                    role="separator"
                    aria-orientation="vertical"
                    aria-valuemin={CHAT_PANEL_MIN_WIDTH}
                    aria-valuemax={typeof window !== 'undefined' ? getMaxChatPaneWidth() : CHAT_PANEL_MIN_WIDTH}
                    aria-valuenow={Math.round(chatPaneWidth ?? CHAT_PANEL_MIN_WIDTH)}
                    aria-label={t('chat.resizeWidth')}
                    title={t('chat.resizeWidth')}
                    tabIndex={0}
                    onMouseDown={handleChatResizeStart}
                    onKeyDown={handleChatResizeKeyDown}
                  />
                )}

                <ErrorBoundary level="panel" resetKeys={[activeView.kind]}>
                  <ChatArea
                    onUpdateTools={handleUpdateTools}
                    onOpenToolPanel={openToolPanel}
                    onToggleToolPanel={toggleToolPanel}
                    toolPanelToggleRef={toolPanelToggleButtonRef}
                    isToolPanelOpen={isToolPanelOpen}
                    onToggleFilesDrawer={toggleFilesDrawer}
                    filesDrawerToggleRef={filesDrawerToggleButtonRef}
                    isFilesDrawerOpen={isFilesDrawerOpen}
                    hasTools={tools.length > 0}
                    allowEmptyInspector
                    onModelNotConfigured={onModelMissing}
                    onStartSetup={openSetupInInspector}
                  />
                </ErrorBoundary>
              </div>

              {isInspectorOverlay && isInspectorOpen && (
                <div
                  className="absolute inset-0 z-[15] bg-black/20"
                  aria-hidden="true"
                  onClick={requestCloseInspector}
                />
              )}

              {inspectorMode !== 'closed' && (
                <WorkspaceInspector
                  activeTab={inspectorMode}
                  onTabChange={setInspectorMode}
                  onClose={closeInspector}
                  tools={tools}
                  toolFocusTarget={toolFocusTarget}
                  setupStep={setupStep}
                  onSetupStepChange={setSetupStep}
                  knowledgeTarget={knowledgeTarget}
                  onSelectKnowledgeTarget={setKnowledgeTarget}
                  closeGuardRef={inspectorGuardRef}
                />
              )}
            </div>
            {isResizingChat && <div className="fixed inset-0 z-[3000] cursor-ew-resize select-none" aria-hidden="true" />}

            {activeView.kind === 'settings' && (
              <div className="flex min-w-0 flex-auto overflow-hidden bg-[var(--frame-surface)]">
                <ErrorBoundary level="panel" resetKeys={[activeView.kind, activeView.section]}>
                  <SettingsPanel
                    section={activeView.section}
                    onOpenDatabaseSettings={() => setActiveView({ kind: 'settings', section: 'database' })}
                  />
                </ErrorBoundary>
              </div>
            )}
          </main>
        </div>
      </div>
    </SessionProvider>
    </ReadinessProvider>
  );
};

const App: React.FC = () => {
  const [startupState, setStartupState] = useState<StartupState>('checking');
  const [startupError, setStartupError] = useState<string | null>(null);
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [modelMissingSignal, setModelMissingSignal] = useState(0);
  const { status, authError, retryAuth } = useAuth();
  const { t } = useLanguage();

  useEffect(() => {
    if (status !== 'authenticated') {
      return;
    }

    let cancelled = false;
    setStartupState('checking');
    setStartupError(null);

    const completeStartupCheck = async () => {
      try {
        // Reading the settings proves the runtime answers; what is set up is the checklist's business.
        await getConfigViaRuntime();
        if (cancelled) return;
        setStartupError(null);
        setStartupState('ready');
      } catch (error) {
        console.error('Startup config check failed:', error);
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error ?? '');
          setStartupError(message.trim() || null);
          setStartupState('error');
        }
      }
    };

    void completeStartupCheck();
    return () => {
      cancelled = true;
    };
  }, [status, startupAttempt]);

  const markModelMissing = useCallback(() => setModelMissingSignal((signal) => signal + 1), []);

  if (status === 'checking') {
    return <div className={APP_LOADING}>{t('app.preparing')}</div>;
  }

  if (status === 'error') {
    return (
      <div className={APP_LOADING} role="alert">
        <div className="flex max-w-[440px] flex-col items-center gap-3 rounded-xl border border-border bg-white px-6 py-5 text-center shadow-sm">
          <p className="m-0 text-sm font-semibold text-foreground">{t('app.connectionError')}</p>
          {authError && <p className="m-0 text-xs font-normal text-muted-foreground">{authError}</p>}
          <button
            type="button"
            className="inline-flex cursor-pointer items-center rounded-md border border-border bg-background px-3.5 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
            onClick={retryAuth}
          >
            {t('app.retry')}
          </button>
        </div>
      </div>
    );
  }

  if (status === 'anonymous') {
    return <LoginView />;
  }

  return (
    <PreviewProvider>
      <AppShell
        startupState={startupState}
        startupError={startupError}
        onRetryStartup={() => setStartupAttempt((attempt) => attempt + 1)}
        modelMissingSignal={modelMissingSignal}
        onModelMissing={markModelMissing}
      />
      <GlobalPreviewModal />
      {/* Short confirmations and errors from the sidebar. */}
      <Toaster position="bottom-center" offset={112} />
    </PreviewProvider>
  );
};

/** The workspace app, loaded lazily by Root for /app and the desktop runtime. */
const AppRoot: React.FC = () => (
  <AuthProvider>
    <App />
  </AuthProvider>
);

export default AppRoot;
