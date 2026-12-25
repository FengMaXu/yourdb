import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import Sidebar from '../Sidebar';
import AppRoot from '../../App';
import { CHAT_VIEW } from '../workspace-view';
import type { ToolData, ToolPanelFocusTarget } from '../ToolPanel';

const mockMediaMatches = vi.hoisted(() => ({ narrow: false, compactDesktop: false }));
const mockChatState = vi.hoisted(() => ({
  unmountTriggerOnOpen: false,
}));

vi.mock('../../hooks/useMediaQuery', () => ({
  NARROW_QUERY: '(max-width: 720px)',
  COMPACT_DESKTOP_QUERY: '(max-width: 1119px)',
  useMediaQuery: (query: string) => {
    if (query === '(max-width: 720px)') return mockMediaMatches.narrow;
    if (query === '(max-width: 1119px)') return mockMediaMatches.narrow || mockMediaMatches.compactDesktop;
    return false;
  },
}));

vi.mock('../../hooks/useAuth', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    status: 'authenticated',
    mode: 'local',
    user: null,
    login: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('../../hooks/useReadiness', () => ({
  ReadinessProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReadiness: () => ({
    ready: true,
    remaining: 0,
    model: 'configured',
    database: 'configured',
    recheck: vi.fn(),
    openSettings: vi.fn(),
  }),
}));

vi.mock('../../hooks/useSession', () => ({
  SessionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useSession: () => ({
    tasks: [{ id: 'task-1', name: 'Sales Task' }],
    sessions: [{ id: 'session-1', taskId: 'task-1', name: 'Q1 Analysis' }],
    currentTask: { id: 'task-1', name: 'Sales Task' },
    currentSession: { id: 'session-1', taskId: 'task-1', name: 'Q1 Analysis' },
    currentTranscript: [],
    attachedFiles: [],
    setAttachedFiles: vi.fn(),
    toggleAttachedFile: vi.fn(),
    isFileAttached: vi.fn(() => false),
    createTask: vi.fn(),
    createSession: vi.fn(),
    switchTask: vi.fn(),
    switchSession: vi.fn(),
    deleteTask: vi.fn(),
    deleteSession: vi.fn(),
    renameTask: vi.fn(),
    renameSession: vi.fn(),
    runActivity: new Map(),
  }),
}));

vi.mock('../../api/runtime-client', () => ({
  getConfigViaRuntime: vi.fn(async () => ({})),
  listKnowledgeViaRuntime: vi.fn(async () => []),
  readKnowledgeViaRuntime: vi.fn(async () => ({ content: '' })),
  saveKnowledgeViaRuntime: vi.fn(async () => ({})),
  listWorkspaceFilesViaRuntime: vi.fn(async () => []),
  deleteWorkspaceFileViaRuntime: vi.fn(async () => ({})),
}));

vi.mock('../SettingsPanel', () => ({
  default: function MockSettingsPanel({ section }: { section: string }) {
    return (
      <section aria-label="Settings panel" data-section={section}>
        <button type="button">Settings Control</button>
      </section>
    );
  },
}));

vi.mock('../ChatArea', () => ({
  default: function MockChatArea({
    onOpenToolPanel,
    onToggleToolPanel,
    toolPanelToggleRef,
    isToolPanelOpen,
    onToggleFilesDrawer,
    filesDrawerToggleRef,
    isFilesDrawerOpen,
  }: {
    onUpdateTools?: (tools: ToolData[]) => void;
    onOpenToolPanel?: (target?: Omit<ToolPanelFocusTarget, 'seq'>) => void;
    onToggleToolPanel?: () => void;
    toolPanelToggleRef?: React.Ref<HTMLButtonElement>;
    isToolPanelOpen?: boolean;
    onToggleFilesDrawer?: () => void;
    filesDrawerToggleRef?: React.Ref<HTMLButtonElement>;
    isFilesDrawerOpen?: boolean;
    hasTools?: boolean;
  }) {
    const [showRowTrigger, setShowRowTrigger] = useState(true);
    return (
      <div>
        <button
          ref={filesDrawerToggleRef}
          type="button"
          onClick={onToggleFilesDrawer}
          aria-pressed={isFilesDrawerOpen}
          aria-label="Toggle session files"
        >
          Files
        </button>
        <button
          ref={toolPanelToggleRef}
          type="button"
          onClick={onToggleToolPanel}
          aria-pressed={isToolPanelOpen}
          aria-label="Toggle tool details"
        >
          Details
        </button>
        {showRowTrigger && (
          <button
            type="button"
            onClick={() => {
              onOpenToolPanel?.({ turnKey: 'turn-1', messageId: 'm1', toolCallId: 'tool-1', tab: 'trace' });
              if (mockChatState.unmountTriggerOnOpen) {
                setShowRowTrigger(false);
              }
            }}
          >
            Inspect SQL Tool
          </button>
        )}
      </div>
    );
  },
}));

const nextFrame = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => resolve());
});

describe('Sidebar and drawer keyboard accessibility', () => {
  beforeEach(() => {
    mockMediaMatches.narrow = false;
    mockMediaMatches.compactDesktop = false;
    mockChatState.unmountTriggerOnOpen = false;
    localStorage.setItem('app_language', 'en');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the PanelLeft pin toggle mounted and operable when Sidebar is collapsed', () => {
    const onTogglePinned = vi.fn();
    render(
      <LanguageProvider>
        <Sidebar
          activeView={CHAT_VIEW}
          onNavigate={vi.fn()}
          collapsed={true}
          pinned={false}
          onTogglePinned={onTogglePinned}
        />
      </LanguageProvider>,
    );

    const toggle = screen.getByRole('button', { name: 'Open sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'workspace-sidebar');

    fireEvent.click(toggle);
    expect(onTogglePinned).toHaveBeenCalledTimes(1);
  });

  it('keeps the collapsed 64px rail fixed on hover and focus until explicitly toggled open', async () => {
    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const collapseButton = await screen.findByRole('button', { name: 'Close sidebar' });
    fireEvent.click(collapseButton);

    const nav = screen.getByRole('navigation');
    const sidebarShell = nav.parentElement as HTMLElement;
    expect(nav).toHaveAttribute('data-rail', 'true');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-rail-width)]');

    vi.useFakeTimers();

    // Hovering or focusing icons in the collapsed rail must not expand it or shift layout.
    fireEvent.mouseEnter(sidebarShell);
    const expandButton = screen.getByRole('button', { name: 'Open sidebar' });
    expandButton.focus();
    fireEvent.focus(expandButton);
    const newTaskButton = screen.getByRole('button', { name: 'New Task' });
    newTaskButton.focus();
    fireEvent.focus(newTaskButton);

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(nav).toHaveAttribute('data-rail', 'true');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-rail-width)]');
    expect(sidebarShell.className).not.toContain('w-[var(--sidebar-width)]');

    // Only explicit activation of the toggle button restores the expanded sidebar.
    fireEvent.click(expandButton);
    expect(nav).not.toHaveAttribute('data-rail');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');
  });

  it('renders an edge-to-edge three-column desktop shell and keeps the sidebar open when right panels open', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });

    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const nav = await screen.findByRole('navigation');
    const sidebarShell = nav.parentElement as HTMLElement;
    const workspaceShell = sidebarShell.parentElement as HTMLElement;

    // Outer shell fills edge to edge without inset margin, rounded card frame, or outer border/shadow.
    expect(workspaceShell.className).not.toContain('m-3.5');
    expect(workspaceShell.className).not.toContain('rounded-xl');
    expect(workspaceShell.className).not.toContain('shadow-');
    expect(sidebarShell.className).toContain('border-r');
    expect(sidebarShell.className).toContain('border-border');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');

    // Opening ToolPanel keeps the left sidebar open and renders the vertical resize separator.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle tool details' }));
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(nav).not.toHaveAttribute('data-rail');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');
    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    // At 1280px with 248px fallback sidebar and zero outer chrome allowance: max chat width = 1280 - 248 - 300 = 732.
    expect(separator).toHaveAttribute('aria-valuemax', '732');

    // Switching to WorkspaceFilesDrawer also keeps the left sidebar open.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle session files' }));
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(nav).not.toHaveAttribute('data-rail');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');

    // Closing the right panel does not override a manually collapsed desktop sidebar.
    fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));
    expect(nav).toHaveAttribute('data-rail', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(nav).toHaveAttribute('data-rail', 'true');
  });

  it('auto-collapses the sidebar on compact desktop (< 1120px) when a right panel opens and restores it on close', async () => {
    mockMediaMatches.compactDesktop = true;

    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const nav = await screen.findByRole('navigation');
    const sidebarShell = nav.parentElement as HTMLElement;
    expect(nav).not.toHaveAttribute('data-rail');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');

    // Opening WorkspaceFilesDrawer below 1120px collapses the left sidebar to the 64px rail.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle session files' }));
    expect(await screen.findByRole('tablist')).toBeInTheDocument();
    expect(nav).toHaveAttribute('data-rail', 'true');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-rail-width)]');

    // Closing the right drawer restores the expanded sidebar.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(nav).not.toHaveAttribute('data-rail');
    expect(sidebarShell.className).toContain('w-[var(--sidebar-width)]');
  });

  it('restores focus to the triggering button when ToolPanel closes', async () => {
    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const trigger = await screen.findByRole('button', { name: 'Inspect SQL Tool' });
    trigger.focus();
    fireEvent.click(trigger);

    const closeButton = await screen.findByRole('button', { name: 'Close' });
    closeButton.focus();
    fireEvent.click(closeButton);

    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('falls back to the ChatArea tool-panel toggle button when the original ToolPanel trigger unmounts', async () => {
    mockChatState.unmountTriggerOnOpen = true;

    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const trigger = await screen.findByRole('button', { name: 'Inspect SQL Tool' });
    const detailsToggle = screen.getByRole('button', { name: 'Toggle tool details' });
    trigger.focus();
    fireEvent.click(trigger);

    expect(screen.queryByRole('button', { name: 'Inspect SQL Tool' })).not.toBeInTheDocument();

    const closeButton = await screen.findByRole('button', { name: 'Close' });
    closeButton.focus();
    fireEvent.click(closeButton);

    await waitFor(() => {
      expect(document.activeElement).toBe(detailsToggle);
    });
  });

  it('switches from ToolPanel to WorkspaceFilesDrawer without bouncing focus to chat, then restores focus on close', async () => {
    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const trigger = await screen.findByRole('button', { name: 'Inspect SQL Tool' });
    const filesToggle = screen.getByRole('button', { name: 'Toggle session files' });
    trigger.focus();
    fireEvent.click(trigger);

    // Switch directly from ToolPanel to WorkspaceFilesDrawer via the files toggle button.
    filesToggle.focus();
    fireEvent.click(filesToggle);

    const filesCloseButton = await screen.findByRole('button', { name: 'Close' });
    expect(screen.getByRole('tablist')).toBeInTheDocument();

    // Switching drawers must not bounce focus back to the previous ToolPanel trigger.
    await act(async () => {
      await nextFrame();
      await nextFrame();
    });
    expect(document.activeElement).toBe(filesToggle);

    // Closing WorkspaceFilesDrawer returns focus to the files toggle button.
    filesCloseButton.focus();
    fireEvent.click(filesCloseButton);

    await waitFor(() => {
      expect(document.activeElement).toBe(filesToggle);
    });
  });

  it('falls back to the files toggle when switching from ToolPanel to WorkspaceFilesDrawer after the original trigger unmounted', async () => {
    mockChatState.unmountTriggerOnOpen = true;

    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const trigger = await screen.findByRole('button', { name: 'Inspect SQL Tool' });
    const filesToggle = screen.getByRole('button', { name: 'Toggle session files' });
    trigger.focus();
    fireEvent.click(trigger);

    expect(screen.queryByRole('button', { name: 'Inspect SQL Tool' })).not.toBeInTheDocument();

    // Keep focus inside ToolPanel while switching to Files (simulates mouse/programmatic switch).
    const toolCloseButton = await screen.findByRole('button', { name: 'Close' });
    toolCloseButton.focus();
    fireEvent.click(filesToggle);

    const filesCloseButton = await screen.findByRole('button', { name: 'Close' });
    filesCloseButton.focus();
    fireEvent.click(filesCloseButton);

    await waitFor(() => {
      expect(document.activeElement).toBe(filesToggle);
    });
  });

  it('does not bounce focus back to chat when navigating to Settings while ToolPanel is open, and preserves single main and skip link', async () => {
    const { container } = render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const trigger = await screen.findByRole('button', { name: 'Inspect SQL Tool' });
    const main = screen.getByRole('main');
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(main).toHaveAttribute('id', 'main-content');
    expect(container.querySelector('a[href="#main-content"]')).toBeInTheDocument();

    // Open ToolPanel from chat.
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();

    // Navigate to Settings from the sidebar while ToolPanel is open.
    const settingsToggle = screen.getByRole('button', { name: 'Settings' });
    settingsToggle.focus();
    fireEvent.click(settingsToggle);

    const modelSectionButton = await screen.findByRole('button', { name: 'Model' });
    modelSectionButton.focus();
    fireEvent.click(modelSectionButton);

    const settingsControl = await screen.findByRole('button', { name: 'Settings Control' });
    settingsControl.focus();

    await act(async () => {
      await nextFrame();
      await nextFrame();
    });

    // Focus stays in Settings (never sent back to chat), and single <main> + skip link remain intact.
    expect(document.activeElement).toBe(settingsControl);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(container.querySelector('a[href="#main-content"]')).toBeInTheDocument();
  });

  it('returns focus on Escape and backdrop click for mobile sidebar and mobile right drawer (including unmounted trigger fallback)', async () => {
    mockMediaMatches.narrow = true;

    const { container } = render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const mobileOpener = await screen.findByRole('button', { name: 'Open sidebar' });
    mobileOpener.focus();
    fireEvent.click(mobileOpener);

    // Mobile sidebar drawer is open; close via Escape.
    expect(await screen.findByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      const reopenedButton = screen.getByRole('button', { name: 'Open sidebar' });
      expect(document.activeElement).toBe(reopenedButton);
    });

    // Re-open mobile sidebar and close via backdrop click.
    fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const backdrop = container.querySelector('.fixed.inset-0.z-20');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);

    await waitFor(() => {
      const reopenedButton = screen.getByRole('button', { name: 'Open sidebar' });
      expect(document.activeElement).toBe(reopenedButton);
    });

    // Mobile ToolPanel: pressing Escape closes the drawer and restores focus to the trigger.
    const trigger = screen.getByRole('button', { name: 'Inspect SQL Tool' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    // Mobile ToolPanel with unmounted trigger: Escape falls back to the tool-panel toggle button.
    mockChatState.unmountTriggerOnOpen = true;
    const detailsToggle = screen.getByRole('button', { name: 'Toggle tool details' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.queryByRole('button', { name: 'Inspect SQL Tool' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(document.activeElement).toBe(detailsToggle);
    });
  });
});
