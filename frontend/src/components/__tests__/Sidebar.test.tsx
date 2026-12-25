import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import Sidebar from '../Sidebar';
import { CHAT_VIEW, type WorkspaceView } from '../workspace-view';
import type { Session, Task } from '../../hooks/useSession';
import { LanguageProvider } from '../../context/LanguageContext';

const runtimeApi = vi.hoisted(() => ({
    listKnowledgeViaRuntime: vi.fn(),
    readKnowledgeViaRuntime: vi.fn(),
    saveKnowledgeViaRuntime: vi.fn(),
}));
vi.mock('../../api/runtime-client', () => runtimeApi);

const sessionMock = vi.hoisted(() => ({
    tasks: [] as Task[],
    sessions: [] as Session[],
    currentTask: null as Task | null,
    currentSession: null as Session | null,
    createTask: vi.fn(),
    createSession: vi.fn(),
    switchTask: vi.fn(),
    switchSession: vi.fn(),
    deleteTask: vi.fn(),
    deleteSession: vi.fn(),
    updateTaskName: vi.fn(),
    updateSessionName: vi.fn(),
}));
vi.mock('../../hooks/useSession', () => ({
    useSession: () => sessionMock,
}));

const authMock = vi.hoisted(() => ({
    user: { username: 'admin', display_name: 'Admin User' },
    logout: vi.fn(),
}));
vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => authMock,
}));

const NOW = Date.now();
const taskA: Task = {
    id: 't-1',
    name: '销售趋势分析',
    createdAt: new Date(NOW - 30_000).toISOString(),
    updatedAt: new Date(NOW - 30_000).toISOString(),
};
const sessionA1: Session = {
    id: 's-1',
    taskId: 't-1',
    name: '销售趋势分析',
    createdAt: new Date(NOW - 30_000).toISOString(),
};
const taskB: Task = {
    id: 't-2',
    name: '季度复盘',
    createdAt: new Date(NOW - 24 * 3_600_000).toISOString(),
    updatedAt: new Date(NOW - 18 * 3_600_000).toISOString(),
};
const sessionB1: Session = {
    id: 's-2',
    taskId: 't-2',
    name: '华东区收入',
    createdAt: new Date(NOW - 18 * 3_600_000).toISOString(),
};
const sessionB2: Session = {
    id: 's-3',
    taskId: 't-2',
    name: '华南区收入',
    createdAt: new Date(NOW - 26 * 3_600_000).toISOString(),
};

function SidebarHarness({
    initialView = CHAT_VIEW,
    collapsed = false,
    pinned = true,
    onTogglePinned = vi.fn(),
}: {
    initialView?: WorkspaceView;
    collapsed?: boolean;
    pinned?: boolean;
    onTogglePinned?: () => void;
}) {
    const [activeView, setActiveView] = useState<WorkspaceView>(initialView);
    return (
        <LanguageProvider>
            <Sidebar
                activeView={activeView}
                onNavigate={setActiveView}
                collapsed={collapsed}
                pinned={pinned}
                onTogglePinned={onTogglePinned}
            />
        </LanguageProvider>
    );
}

describe('Sidebar reference hierarchy, search, and compact footer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionMock.createTask.mockResolvedValue(true);
        sessionMock.tasks = [taskA];
        sessionMock.sessions = [sessionA1];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;
        runtimeApi.listKnowledgeViaRuntime.mockResolvedValue([
            {
                path: 'doc/metrics_catalog.md',
                size: 512,
                modifiedAt: NOW,
                name: '核心指标口径',
                description: '统一业务指标定义',
                knowledgeId: 'kb-metrics-001',
                readOnly: true,
            },
            {
                path: 'doc/sales_schema.md',
                size: 256,
                modifiedAt: NOW,
                name: '销售数据表结构',
                knowledgeId: 'kb-schema-002',
            },
        ]);
    });

    it('renders BrandWordmark and a single + New pill in the header, Global settings directly, and a compact bottom utility bar', () => {
        const onTogglePinned = vi.fn();
        render(<SidebarHarness onTogglePinned={onTogglePinned} />);

        // Header has BrandWordmark and a single + New pill button (no duplicate New Task list row).
        expect(screen.getByRole('img', { name: 'yourdb' })).toBeInTheDocument();
        const newButtons = screen.getAllByRole('button', { name: '新建任务' });
        expect(newButtons).toHaveLength(1);
        expect(newButtons[0]).toHaveTextContent('新建');
        fireEvent.click(newButtons[0]);
        expect(sessionMock.createTask).toHaveBeenCalledTimes(1);

        // Workspace and Global section labels are present.
        expect(screen.getByText('工作区')).toBeInTheDocument();
        expect(screen.getByText('全局')).toBeInTheDocument();

        // Global section renders Model, Database, Channels, Advanced directly (no top-level Plugins/Environment).
        expect(screen.getByRole('button', { name: '模型' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '数据库' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '消息渠道' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '高级' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '插件管理' })).toBeNull();
        expect(screen.queryByRole('button', { name: '环境' })).toBeNull();

        // Clicking Model navigates to Settings -> Model and marks it active.
        fireEvent.click(screen.getByRole('button', { name: '模型' }));
        expect(screen.getByRole('button', { name: '模型' })).toHaveAttribute('aria-current', 'page');

        // Compact bottom utility bar has accessible icon buttons with aria-label and title.
        const pinBtn = screen.getByRole('button', { name: '关闭侧边栏' });
        expect(pinBtn).toHaveAttribute('title', '关闭侧边栏');
        expect(pinBtn).toHaveAttribute('aria-expanded', 'true');
        expect(pinBtn).toHaveAttribute('aria-controls', 'workspace-sidebar');
        fireEvent.click(pinBtn);
        expect(onTogglePinned).toHaveBeenCalledTimes(1);

        const langBtn = screen.getByRole('button', { name: '语言：切换到英文' });
        expect(langBtn).toHaveAttribute('title', '语言：切换到英文');

        const profileBtn = screen.getByRole('button', { name: '当前账号：Admin User' });
        expect(profileBtn).toHaveAttribute('title', '当前账号：Admin User');

        const logoutBtn = screen.getByRole('button', { name: '退出' });
        expect(logoutBtn).toHaveAttribute('title', '退出');
        fireEvent.click(logoutBtn);
        expect(authMock.logout).toHaveBeenCalledTimes(1);
    });

    it('renders relative timestamps on single-session and child session rows and session counts on multi-session folders', () => {
        sessionMock.tasks = [taskA, taskB];
        sessionMock.sessions = [sessionA1, sessionB1, sessionB2];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;

        render(<SidebarHarness />);

        // Single-session task renders as a flat row with relative timestamp meta ("刚刚").
        const flatRow = screen.getByRole('button', { name: /销售趋势分析/ });
        expect(flatRow).not.toHaveAttribute('aria-expanded');
        expect(flatRow).toHaveAttribute('aria-current', 'page');
        expect(flatRow).toHaveTextContent('刚刚');

        // Multi-session task renders as an expandable folder with session count meta ("2").
        const folderBtn = screen.getByRole('button', { name: /季度复盘/ });
        expect(folderBtn).toHaveAttribute('aria-expanded', 'false');
        expect(folderBtn).toHaveTextContent('2');

        // Expanding reveals child sessions with relative timestamps ("18h", "1d").
        fireEvent.click(folderBtn);
        expect(folderBtn).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('button', { name: /华东区收入/ })).toHaveTextContent('18h');
        expect(screen.getByRole('button', { name: /华南区收入/ })).toHaveTextContent('1d');
    });

    it('filters tasks, child sessions, and knowledge entries in real time, and supports one-click clear on empty results', async () => {
        sessionMock.tasks = [taskA, taskB];
        sessionMock.sessions = [sessionA1, sessionB1, sessionB2];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;

        render(<SidebarHarness />);

        const searchInput = screen.getByRole('searchbox', { name: '搜索' });

        // Filter by child session name: auto-expands parent folder and hides non-matching tasks/sessions.
        fireEvent.change(searchInput, { target: { value: '华南' } });
        expect(screen.queryByRole('button', { name: /销售趋势分析/ })).toBeNull();
        expect(screen.getByRole('button', { name: /季度复盘/ })).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('button', { name: /华南区收入/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /华东区收入/ })).toBeNull();

        // Filter by knowledge title: loads and surfaces matching knowledge document.
        fireEvent.change(searchInput, { target: { value: '核心指标' } });
        expect(await screen.findByRole('button', { name: '核心指标口径' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '销售数据表结构' })).toBeNull();

        // Unmatched query shows empty filter note with one-click clear button.
        expect(screen.getByRole('status')).toHaveTextContent('未找到匹配的任务或会话');
        const clearButtons = screen.getAllByRole('button', { name: '清除搜索' });
        fireEvent.click(clearButtons[clearButtons.length - 1]);

        expect(searchInput).toHaveValue('');
        expect(screen.getByRole('button', { name: /销售趋势分析/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /季度复盘/ })).toBeInTheDocument();
    });

    it('renders complete English translations when locale is en', () => {
        localStorage.setItem('app_language', 'en');
        sessionMock.tasks = [taskA, taskB];
        sessionMock.sessions = [sessionA1, sessionB1, sessionB2];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;

        render(<SidebarHarness />);

        expect(screen.getByRole('button', { name: 'New Task' })).toHaveTextContent('New');
        expect(screen.getByPlaceholderText('Search')).toBeInTheDocument();
        expect(screen.getByText('Workspace')).toBeInTheDocument();
        expect(screen.getByText('Global')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /销售趋势分析/ })).toHaveTextContent('now');
        expect(screen.getByRole('button', { name: 'Model' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Database' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Channels' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Advanced' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Language: Switch to Chinese' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Account: Admin User' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    });

    it('collapses single-root doc/ in Knowledge Base, omits inline IDs, and keeps metadata in row tooltips', async () => {
        render(<SidebarHarness />);

        fireEvent.click(screen.getByRole('button', { name: /知识库/ }));

        const metricsRow = await screen.findByRole('button', { name: '核心指标口径' });
        expect(metricsRow).toBeInTheDocument();
        // Single-root doc/ folder is collapsed away.
        expect(screen.queryByRole('button', { name: 'doc' })).toBeNull();
        // Inline secondary ID is omitted from the visible label.
        expect(metricsRow.textContent).toBe('核心指标口径');
        // Full metadata (knowledgeId, path, built-in status) is preserved in the tooltip.
        const tooltip = metricsRow.getAttribute('title') ?? '';
        expect(tooltip).toContain('kb-metrics-001');
        expect(tooltip).toContain('doc/metrics_catalog.md');
        expect(tooltip).toContain('只读');

        await waitFor(() => {
            expect(screen.getByRole('button', { name: '销售数据表结构' })).toBeInTheDocument();
        });
    });

    it('applies an inset focus-visible outline without outline-none on the knowledge editor textarea', async () => {
        runtimeApi.readKnowledgeViaRuntime.mockResolvedValue('# Sales Schema\n\nInitial content');

        render(<SidebarHarness />);

        fireEvent.click(screen.getByRole('button', { name: /知识库/ }));
        fireEvent.click(await screen.findByRole('button', { name: '销售数据表结构' }));
        fireEvent.click(await screen.findByRole('button', { name: '编辑文件' }));

        const textarea = await screen.findByRole('textbox', { name: /销售数据表结构/ });
        expect(textarea).not.toHaveClass('outline-none');
        expect(textarea).not.toHaveClass('focus-visible:outline-none');
        expect(textarea).toHaveClass(
            'focus-visible:outline-2',
            'focus-visible:-outline-offset-2',
            'focus-visible:outline-brand',
        );
    });
});
