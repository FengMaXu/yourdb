import React, { useEffect, useState, useCallback, useRef } from 'react';
import { PanelLeft } from 'lucide-react';
import Sidebar from './components/Sidebar';
import ChatArea from './components/ChatArea';
import ToolPanel, { type ToolData, type ToolPanelFocusTarget } from './components/ToolPanel';
import SettingsPanel from './components/SettingsPanel';
import PluginsPanel from './components/PluginsPanel';
import { CHAT_VIEW, type WorkspaceView } from './components/workspace-view';
import { SetupPrompt } from './components/ModelSetupPrompt';
import { ReadinessProvider, useReadiness } from './hooks/useReadiness';
import type { SettingsSection } from './components/SettingsPanel';
import { SessionProvider } from './hooks/useSession';
import { NARROW_QUERY, useMediaQuery } from './hooks/useMediaQuery';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { useLanguage } from './context/LanguageContext';
import { PreviewProvider } from './context/PreviewContext';
import { getConfigViaRuntime } from './api/runtime-client';
import LoginView from './components/LoginView';
import GlobalPreviewModal from './components/common/GlobalPreviewModal';
import { Toaster } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import { SkipLink } from './components/SkipLink';

type StartupState = 'checking' | 'ready' | 'error';

interface AppShellProps {
  startupState: StartupState;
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

/** The "N steps left" strip; it also re-checks setup on the way back from settings, which save without notifying the shell. */
const SetupBanner: React.FC<{ isChatView: boolean; hidden: boolean }> = ({ isChatView, hidden }) => {
  const readiness = useReadiness();
  const readyRef = useRef(readiness.ready);
  readyRef.current = readiness.ready;
  const { recheck } = readiness;
  useEffect(() => {
    if (isChatView && !readyRef.current) recheck();
  }, [isChatView, recheck]);
  if (hidden || readiness.remaining === 0) return null;
  const next = readiness.model === 'missing' ? 'model' : 'database';
  return <SetupPrompt remaining={readiness.remaining} next={next} onConfigure={() => readiness.openSettings(next)} />;
};

const AppShell: React.FC<AppShellProps> = ({ startupState, onRetryStartup, modelMissingSignal, onModelMissing }) => {
  const { t } = useLanguage();
  const [tools, setTools] = useState<ToolData[]>([]);
  const [isToolPanelOpen, setIsToolPanelOpen] = useState(false);
  const [toolFocusTarget, setToolFocusTarget] = useState<ToolPanelFocusTarget | null>(null);
  const toolFocusSeqRef = useRef(0);
  // The sidebar follows the tool panel (closed while it is open, open otherwise).
  // A manual toggle overrides that only until the tool panel next opens or closes.
  const [sidebarOverride, setSidebarOverride] = useState<boolean | null>(null);
  // On a narrow window the full sidebar would squeeze the page, so it starts as the rail.
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const isSidebarOpen = sidebarOverride ?? (!isToolPanelOpen && !isNarrow);
  const [isSidebarPeeking, setIsSidebarPeeking] = useState(false);
  const [activeView, setActiveView] = useState<WorkspaceView>(CHAT_VIEW);
  const activeViewRef = useRef<WorkspaceView>(activeView);
  activeViewRef.current = activeView;
  const sidebarPeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSidebarHoveredRef = useRef(false);
  const isSidebarFocusedRef = useRef(false);
  const sidebarPeekDismissedRef = useRef(false);
  const pendingFocusRafRef = useRef<number | null>(null);
  const toolPanelOpenerRef = useRef<HTMLElement | null>(null);
  const toolPanelToggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const mobileSidebarOpenerRef = useRef<HTMLButtonElement | null>(null);

  const previousToolsRef = useRef<ToolData[]>([]);
  const chatPanelShellRef = useRef<HTMLDivElement>(null);
  const chatMainPaneRef = useRef<HTMLDivElement>(null);
  const chatResizeStartRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const chatPaneRatioRef = useRef<number | null>(null);
  // While the chat pane is resized, a full-window layer carries the cursor and keeps text from being selected.
  const [isResizingChat, setIsResizingChat] = useState(false);
  const [chatPaneWidth, setChatPaneWidth] = useState<number | null>(null);

  const scheduleFocus = useCallback((focusFn: () => void) => {
    if (pendingFocusRafRef.current != null) {
      cancelAnimationFrame(pendingFocusRafRef.current);
    }
    pendingFocusRafRef.current = requestAnimationFrame(() => {
      pendingFocusRafRef.current = null;
      focusFn();
    });
  }, []);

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

  useEffect(() => {
    if (!(isSidebarPeeking && !isSidebarOpen && !isNarrow) && !(isNarrow && isSidebarOpen)) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isNarrow && isSidebarOpen) {
        event.preventDefault();
        closeMobileSidebar();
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
  }, [closeMobileSidebar, isNarrow, isSidebarOpen, isSidebarPeeking]);

  useEffect(() => () => {
    if (sidebarPeekTimerRef.current) clearTimeout(sidebarPeekTimerRef.current);
    if (pendingFocusRafRef.current != null) cancelAnimationFrame(pendingFocusRafRef.current);
  }, []);

  const openSettings = useCallback((section: SettingsSection) => setActiveView({ kind: 'settings', section }), []);

  const handleUpdateTools = useCallback((newTools: ToolData[]) => {
    setTools(newTools);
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

  const openToolPanel = useCallback((target?: Omit<ToolPanelFocusTarget, 'seq'>) => {
    if (target) {
      toolFocusSeqRef.current += 1;
      setToolFocusTarget({ ...target, seq: toolFocusSeqRef.current });
    }
    // Clicking a tool row while the panel is already open must not undo a manual sidebar toggle.
    if (isToolPanelOpen) return;
    const active = document.activeElement;
    toolPanelOpenerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    recordChatPaneWidth(getAvailablePaneWidth() * DEFAULT_CHAT_RATIO);
    setSidebarOverride(null);
    setIsToolPanelOpen(true);
  }, [getAvailablePaneWidth, isToolPanelOpen, recordChatPaneWidth]);

  const closeToolPanel = useCallback(() => {
    const opener = toolPanelOpenerRef.current;
    toolPanelOpenerRef.current = null;
    setSidebarOverride(null);
    setIsToolPanelOpen(false);
    setToolFocusTarget(null);
    if (activeViewRef.current.kind !== 'chat') return;
    scheduleFocus(() => {
      if (activeViewRef.current.kind !== 'chat') return;
      if (opener && opener.isConnected && !opener.hasAttribute('disabled')) {
        opener.focus();
        return;
      }
      const toggleButton = toolPanelToggleButtonRef.current;
      if (toggleButton && toggleButton.isConnected && !toggleButton.disabled) {
        toggleButton.focus();
        return;
      }
      chatMainPaneRef.current?.focus();
    });
  }, [scheduleFocus]);

  const toggleToolPanel = useCallback(() => {
    if (isToolPanelOpen) {
      closeToolPanel();
      return;
    }
    openToolPanel();
  }, [closeToolPanel, isToolPanelOpen, openToolPanel]);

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
      <div className={APP_LOADING} role="alert">
        <p>{t('app.startupError')}</p>
        <button type="button" onClick={onRetryStartup}>{t('app.retry')}</button>
      </div>
    );
  }

  return (
    <ReadinessProvider onOpenSettings={openSettings} modelMissingSignal={modelMissingSignal}>
    <SessionProvider>
      <div className="flex h-full min-h-0 w-full flex-col bg-transparent">
        <SkipLink href="#main-content">{t('accessibility.skipToContent')}</SkipLink>
        <SetupBanner isChatView={activeView.kind === 'chat'} hidden={activeView.kind === 'settings'} />

        {/* The framed workspace: inset on a wide window, edge to edge on a phone. */}
        <div className="relative m-3.5 flex min-h-0 flex-1 overflow-hidden rounded-[20px] border border-border bg-[var(--frame-surface)] p-0 shadow-[0_1px_2px_rgba(28,25,23,0.04),0_24px_48px_-32px_rgba(28,25,23,0.18)] max-[1100px]:m-2 max-[720px]:m-0 max-[720px]:rounded-none max-[720px]:border-0">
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
              onNavigate={setActiveView}
              collapsed={!isSidebarOpen && !isSidebarPeeking}
              pinned={isSidebarOpen}
              onExpand={() => setSidebarOverride(true)}
              onTogglePinned={toggleSidebarPinned}
              onCloseMobile={closeMobileSidebar}
            />
          </div>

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
              style={isToolPanelOpen && chatPaneWidth ? { flex: `0 0 ${chatPaneWidth}px`, width: chatPaneWidth } : undefined}
            >
              {isToolPanelOpen && (
                <div
                  className={cn(
                    'group/resize absolute top-[18px] right-0 z-[12] flex h-[calc(100%-36px)] w-4 cursor-ew-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                    'after:h-14 after:w-[3px] after:rounded-full after:bg-[rgba(120,53,15,0.18)] after:opacity-0 after:transition-[opacity,background-color,transform] motion-reduce:after:transition-none',
                    'hover:after:scale-y-[1.08] hover:after:bg-[rgba(194,65,12,0.42)] hover:after:opacity-100',
                    isResizingChat && 'after:scale-y-[1.08] after:bg-[rgba(194,65,12,0.42)] after:opacity-100',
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

              <ChatArea
                onUpdateTools={handleUpdateTools}
                onOpenToolPanel={openToolPanel}
                onToggleToolPanel={toggleToolPanel}
                toolPanelToggleRef={toolPanelToggleButtonRef}
                isToolPanelOpen={isToolPanelOpen}
                hasTools={tools.length > 0}
                onModelNotConfigured={onModelMissing}
              />
            </div>

            {isToolPanelOpen && <ToolPanel tools={tools} focusTarget={toolFocusTarget} onClose={closeToolPanel} />}
          </div>
          {isResizingChat && <div className="fixed inset-0 z-[3000] cursor-ew-resize select-none" aria-hidden="true" />}

          {activeView.kind !== 'chat' && (
            <div className="flex min-w-0 flex-auto overflow-hidden bg-[var(--frame-surface)]">
              {activeView.kind === 'plugins'
                ? <PluginsPanel tab={activeView.tab} onOpenDatabaseSettings={() => setActiveView({ kind: 'settings', section: 'database' })} />
                : <SettingsPanel section={activeView.section} />}
            </div>
          )}
        </div>
      </div>
    </SessionProvider>
    </ReadinessProvider>
  );
};

const App: React.FC = () => {
  const [startupState, setStartupState] = useState<StartupState>('checking');
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [modelMissingSignal, setModelMissingSignal] = useState(0);
  const { status } = useAuth();
  const { t } = useLanguage();

  useEffect(() => {
    if (status !== 'authenticated') {
      return;
    }

    let cancelled = false;
    setStartupState('checking');

    const completeStartupCheck = async () => {
      try {
        // Reading the settings proves the runtime answers; what is set up is the checklist's business.
        await getConfigViaRuntime();
        if (cancelled) return;
        setStartupState('ready');
      } catch (error) {
        console.error('Startup config check failed:', error);
        if (!cancelled) setStartupState('error');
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

  if (status === 'anonymous') {
    return <LoginView />;
  }

  return (
    <PreviewProvider>
      <AppShell
        startupState={startupState}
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
