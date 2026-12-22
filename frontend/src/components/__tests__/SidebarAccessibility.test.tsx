import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import Sidebar from '../Sidebar';
import AppRoot from '../../App';
import { CHAT_VIEW } from '../workspace-view';
import type { ToolData, ToolPanelFocusTarget } from '../ToolPanel';

const mockMediaMatches = vi.hoisted(() => ({ narrow: false }));
const mockChatState = vi.hoisted(() => ({
  unmountTriggerOnOpen: false,
}));

vi.mock('../../hooks/useMediaQuery', () => ({
  NARROW_QUERY: '(max-width: 720px)',
  useMediaQuery: (query: string) => (query === '(max-width: 720px)' ? mockMediaMatches.narrow : false),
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
  getConfigViaRuntime: vi.fn().mockResolvedValue({}),
  listKnowledgeViaRuntime: vi.fn().mockResolvedValue([]),
  readKnowledgeViaRuntime: vi.fn().mockResolvedValue({ content: '' }),
  saveKnowledgeViaRuntime: vi.fn().mockResolvedValue({}),
}));

vi.mock('../ChatArea', () => ({
  default: function MockChatArea({
    onOpenToolPanel,
    onToggleToolPanel,
    toolPanelToggleRef,
    isToolPanelOpen,
  }: {
    onUpdateTools?: (tools: ToolData[]) => void;
    onOpenToolPanel?: (target?: Omit<ToolPanelFocusTarget, 'seq'>) => void;
    onToggleToolPanel?: () => void;
    toolPanelToggleRef?: React.Ref<HTMLButtonElement>;
    isToolPanelOpen?: boolean;
    hasTools?: boolean;
  }) {
    const [showRowTrigger, setShowRowTrigger] = useState(true);
    return (
      <main id="main-content">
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
      </main>
    );
  },
}));

describe('Sidebar and drawer keyboard accessibility', () => {
  beforeEach(() => {
    mockMediaMatches.narrow = false;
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

  it('opens desktop sidebar peek on keyboard focus, dismisses on Escape without moving focus, and suppresses immediate re-open', async () => {
    render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const collapseButton = await screen.findByRole('button', { name: 'Close sidebar' });
    fireEvent.click(collapseButton);

    const nav = screen.getByRole('navigation');
    expect(nav).toHaveAttribute('data-rail', 'true');

    vi.useFakeTimers();

    // Move focus out first, then focus into the collapsed rail.
    const detailsButton = screen.getByRole('button', { name: 'Toggle tool details' });
    detailsButton.focus();

    const expandButton = screen.getByRole('button', { name: 'Open sidebar' });
    expandButton.focus();
    fireEvent.focus(expandButton);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(nav).not.toHaveAttribute('data-rail');
    expect(document.activeElement).toBe(expandButton);

    // Pressing Escape dismisses peek immediately without moving focus.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(nav).toHaveAttribute('data-rail', 'true');
    expect(document.activeElement).toBe(expandButton);

    // Moving focus to another button inside the rail does not immediately re-open peek.
    const newTaskButton = screen.getByRole('button', { name: 'New Task' });
    fireEvent.blur(expandButton, { relatedTarget: newTaskButton });
    newTaskButton.focus();
    fireEvent.focus(newTaskButton);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(nav).toHaveAttribute('data-rail', 'true');

    // Blurring outside the sidebar resets dismissal so re-entering opens peek again.
    fireEvent.blur(newTaskButton, { relatedTarget: detailsButton });
    detailsButton.focus();
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(nav).toHaveAttribute('data-rail', 'true');

    expandButton.focus();
    fireEvent.focus(expandButton);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(nav).not.toHaveAttribute('data-rail');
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

  it('returns focus to the mobile sidebar opener when closing the mobile drawer via Escape or backdrop', async () => {
    mockMediaMatches.narrow = true;

    const { container } = render(
      <LanguageProvider>
        <AppRoot />
      </LanguageProvider>,
    );

    const mobileOpener = await screen.findByRole('button', { name: 'Open sidebar' });
    mobileOpener.focus();
    fireEvent.click(mobileOpener);

    // Drawer is now open; close via Escape.
    expect(await screen.findByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      const reopenedButton = screen.getByRole('button', { name: 'Open sidebar' });
      expect(document.activeElement).toBe(reopenedButton);
    });

    // Re-open and close via backdrop click.
    fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
    const backdrop = container.querySelector('.fixed.inset-0.z-20');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop!);

    await waitFor(() => {
      const reopenedButton = screen.getByRole('button', { name: 'Open sidebar' });
      expect(document.activeElement).toBe(reopenedButton);
    });
  });
});
