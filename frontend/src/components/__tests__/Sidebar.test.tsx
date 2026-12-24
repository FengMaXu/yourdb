import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import Sidebar from '../Sidebar';
import { CHAT_VIEW, type WorkspaceView } from '../workspace-view';
import type { Session, Task } from '../../hooks/useSession';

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

vi.mock('../../hooks/useAuth', () => ({
    useAuth: () => ({
        user: { username: 'admin', display_name: 'admin' },
        logout: vi.fn(),
    }),
}));

const taskA: Task = { id: 't-1', name: '销售趋势分析', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
const sessionA1: Session = { id: 's-1', taskId: 't-1', name: '销售趋势分析', createdAt: '2026-01-01' };
const taskB: Task = { id: 't-2', name: '季度复盘', createdAt: '2026-01-02', updatedAt: '2026-01-02' };
const sessionB1: Session = { id: 's-2', taskId: 't-2', name: '华东区收入', createdAt: '2026-01-02' };
const sessionB2: Session = { id: 's-3', taskId: 't-2', name: '华南区收入', createdAt: '2026-01-02' };

function SidebarHarness({ initialView = CHAT_VIEW }: { initialView?: WorkspaceView }) {
    const [activeView, setActiveView] = useState<WorkspaceView>(initialView);
    return <Sidebar activeView={activeView} onNavigate={setActiveView} />;
}

describe('Sidebar simplified navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        sessionMock.tasks = [taskA];
        sessionMock.sessions = [sessionA1];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;
        runtimeApi.listKnowledgeViaRuntime.mockResolvedValue([
            {
                path: 'doc/metrics_catalog.md',
                size: 512,
                modifiedAt: Date.now(),
                name: '核心指标口径',
                description: '统一业务指标定义',
                knowledgeId: 'kb-metrics-001',
                readOnly: true,
            },
            {
                path: 'doc/sales_schema.md',
                size: 256,
                modifiedAt: Date.now(),
                name: '销售数据表结构',
                knowledgeId: 'kb-schema-002',
            },
        ]);
    });

    it('highlights only Current Task in chat view and only Settings in settings view, collapsing tasks when Settings opens', () => {
        render(<SidebarHarness />);

        const currentTaskBtn = screen.getByRole('button', { name: '当前任务' });
        const settingsBtn = screen.getByRole('button', { name: '设置' });

        // Chat view: Current Task is terracotta (text-brand) and expanded; Settings is neutral and collapsed.
        expect(currentTaskBtn.className).toContain('text-brand');
        expect(currentTaskBtn).toHaveAttribute('aria-expanded', 'true');
        expect(settingsBtn.className).not.toContain('text-brand');
        expect(settingsBtn).toHaveAttribute('aria-expanded', 'false');

        // Primary nav omits top-level Plugins.
        expect(screen.queryByRole('button', { name: '插件管理' })).toBeNull();

        // Open Settings menu: Current Task collapses, Settings expands.
        fireEvent.click(settingsBtn);
        expect(currentTaskBtn).toHaveAttribute('aria-expanded', 'false');
        expect(settingsBtn).toHaveAttribute('aria-expanded', 'true');

        // Settings children: Model, Database, Channels, Advanced (no top-level Environment).
        expect(screen.getByRole('button', { name: '模型' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '数据库' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '消息渠道' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '高级' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '环境' })).toBeNull();

        // Navigate to Settings -> Model: only Settings and Model are active; Current Task is neutral.
        fireEvent.click(screen.getByRole('button', { name: '模型' }));
        expect(settingsBtn.className).toContain('text-brand');
        expect(currentTaskBtn.className).not.toContain('text-brand');
        expect(screen.getByRole('button', { name: '模型' })).toHaveAttribute('aria-current', 'page');
    });

    it('flattens single-session tasks into one row and nests multi-session tasks in an expandable folder', () => {
        sessionMock.tasks = [taskA, taskB];
        sessionMock.sessions = [sessionA1, sessionB1, sessionB2];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;

        render(<SidebarHarness />);

        // Single-session task renders as a single flat row without aria-expanded.
        const flatRows = screen.getAllByRole('button', { name: '销售趋势分析' });
        expect(flatRows).toHaveLength(1);
        expect(flatRows[0]).not.toHaveAttribute('aria-expanded');
        expect(flatRows[0]).toHaveAttribute('aria-current', 'page');

        // Multi-session task renders as an expandable folder containing both sessions when expanded.
        const folderBtn = screen.getByRole('button', { name: '季度复盘' });
        expect(folderBtn).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(folderBtn);
        expect(folderBtn).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('button', { name: '华东区收入' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '华南区收入' })).toBeInTheDocument();
    });

    it('collapses single-root doc/ in Knowledge Base, omits inline IDs, and keeps metadata in row tooltips', async () => {
        render(<SidebarHarness />);

        fireEvent.click(screen.getByRole('button', { name: '知识库' }));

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

        fireEvent.click(screen.getByRole('button', { name: '知识库' }));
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

    it('filters tasks and sessions via the top searchbox and clears cleanly', () => {
        sessionMock.tasks = [taskA, taskB];
        sessionMock.sessions = [sessionA1, sessionB1, sessionB2];
        sessionMock.currentTask = taskA;
        sessionMock.currentSession = sessionA1;

        render(<SidebarHarness />);

        const searchInput = screen.getByRole('searchbox', { name: '搜索' });
        fireEvent.change(searchInput, { target: { value: '华东' } });

        expect(screen.queryByRole('button', { name: '销售趋势分析' })).toBeNull();
        expect(screen.getByRole('button', { name: '季度复盘' })).toBeInTheDocument();

        fireEvent.change(searchInput, { target: { value: '不存在的关键词' } });
        expect(screen.getByText('无匹配项')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
        expect(searchInput).toHaveValue('');
        expect(screen.getByRole('button', { name: '销售趋势分析' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '季度复盘' })).toBeInTheDocument();
    });
});
