import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';

const api = vi.hoisted(() => ({
    getConfigViaRuntime: vi.fn(),
    saveConfigViaRuntime: vi.fn(),
    testDbViaRuntime: vi.fn(),
    testLlmViaRuntime: vi.fn(),
    testPythonRuntimeViaRuntime: vi.fn(),
    getMcpConfigViaRuntime: vi.fn(),
    getMcpServersViaRuntime: vi.fn(),
    saveMcpConfigViaRuntime: vi.fn(),
    testMcpServerViaRuntime: vi.fn(),
    restartMcpServerViaRuntime: vi.fn(),
    listSkillsViaRuntime: vi.fn(),
}));
vi.mock('../../api/runtime-client', () => api);

import SettingsPanel from '../SettingsPanel';

describe('SettingsPanel model provider live status feedback', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    it('announces saveFeedback in role=status when enabling a provider fails', async () => {
        api.getConfigViaRuntime.mockResolvedValue({
            provider: 'openai',
            model: 'deepseek-chat',
            base_url: 'https://api.deepseek.com',
            api_key: '',
            llm_enabled: false,
        });
        api.saveConfigViaRuntime.mockRejectedValueOnce(new Error('network error'));

        render(
            <LanguageProvider>
                <SettingsPanel section="model" />
            </LanguageProvider>,
        );

        fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek' }));
        const toggle = await screen.findByRole('switch', { name: '启用提供商' });
        fireEvent.click(toggle);

        await waitFor(() => {
            const status = screen.getByRole('status');
            expect(status).toHaveTextContent(/✗/);
            expect(status).toHaveTextContent(/无法保存设置|Unable to save/);
        });
        expect(screen.getByRole('switch', { name: '启用提供商' })).toHaveAttribute('aria-checked', 'false');
    });

    it('announces saveFeedback in role=status when disabling an enabled provider succeeds', async () => {
        api.getConfigViaRuntime.mockResolvedValue({
            provider: 'openai',
            model: 'deepseek-chat',
            base_url: 'https://api.deepseek.com',
            api_key: '[configured]',
            llm_enabled: true,
        });
        api.saveConfigViaRuntime.mockResolvedValueOnce(undefined);

        render(
            <LanguageProvider>
                <SettingsPanel section="model" />
            </LanguageProvider>,
        );

        fireEvent.click(await screen.findByRole('button', { name: 'DeepSeek' }));
        const toggle = await screen.findByRole('switch', { name: '停用提供商' });
        expect(toggle).toHaveAttribute('aria-checked', 'true');

        fireEvent.click(toggle);

        await waitFor(() => {
            const status = screen.getByRole('status');
            expect(status).toHaveTextContent(/✓/);
            expect(status).toHaveTextContent(/已保存|Saved/);
        });
        expect(screen.getByRole('switch', { name: '启用提供商' })).toHaveAttribute('aria-checked', 'false');
    });
});

describe('SettingsPanel simplified model overview and Advanced grouping', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getConfigViaRuntime.mockResolvedValue({
            provider: 'openai',
            llm_enabled: false,
            base_url: '',
            model: '',
            driver: 'mysql',
            host: 'localhost',
            port: 3306,
            user: 'root',
            password: '',
            database: '',
            python_runtime: { mode: 'bundled' },
        });
        api.getMcpConfigViaRuntime.mockResolvedValue({ servers: [] });
        api.getMcpServersViaRuntime.mockResolvedValue([]);
        api.listSkillsViaRuntime.mockResolvedValue([
            { name: 'sql-analysis', description: 'Run read-only SQL analysis', tools: ['query'] },
        ]);
    });

    it('renders the default model overview without static 20 turns or 2,000 tokens cards', async () => {
        const { container } = render(<SettingsPanel section="model" />);

        expect(await screen.findByText('Agent 工作模型')).toBeInTheDocument();
        expect(container.querySelector('#settings-max-turns')).toBeNull();
        expect(container.querySelector('#settings-max-tokens')).toBeNull();
        expect(screen.queryByText('对话历史限制')).toBeNull();
        expect(screen.queryByText('2,000')).toBeNull();
    });

    it('groups MCP, Environment, and Skills tabs under Settings -> Advanced', async () => {
        render(<SettingsPanel section="advanced" onOpenDatabaseSettings={vi.fn()} />);

        expect(screen.getByRole('heading', { name: '高级' })).toBeInTheDocument();

        const mcpTab = screen.getByRole('tab', { name: 'MCP' });
        const envTab = screen.getByRole('tab', { name: '环境' });
        const skillsTab = screen.getByRole('tab', { name: 'Skills' });

        // MCP tab is active by default.
        expect(await screen.findByText('暂无 MCP 服务器配置')).toBeInTheDocument();

        // Switch to Environment tab (Python runtime settings).
        fireEvent.click(envTab);
        expect(await screen.findByText('Python 环境')).toBeInTheDocument();
        expect(screen.getByLabelText('Python 可执行文件')).toBeInTheDocument();

        // Switch to Skills tab.
        fireEvent.click(skillsTab);
        await waitFor(() => {
            expect(screen.getByText('sql-analysis')).toBeInTheDocument();
        });

        // Switch back to MCP tab.
        fireEvent.click(mcpTab);
        expect(await screen.findByText('暂无 MCP 服务器配置')).toBeInTheDocument();
    });

    it('preserves unsaved MCP server drafts across Advanced tab switches (MCP -> Skills -> MCP and MCP -> Environment -> MCP)', async () => {
        render(<SettingsPanel section="advanced" onOpenDatabaseSettings={vi.fn()} />);

        const mcpTab = screen.getByRole('tab', { name: 'MCP' });
        const envTab = screen.getByRole('tab', { name: '环境' });
        const skillsTab = screen.getByRole('tab', { name: 'Skills' });

        // Wait for initial MCP load, then add a new server draft and type a name.
        expect(await screen.findByText('暂无 MCP 服务器配置')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '添加' }));

        const nameInput = await screen.findByPlaceholderText('my-server');
        fireEvent.change(nameInput, { target: { value: 'draft-analytics-mcp' } });
        expect(nameInput).toHaveValue('draft-analytics-mcp');

        // Round-trip: MCP -> Skills -> MCP retains the unsaved server draft without refetching.
        fireEvent.click(skillsTab);
        expect(await screen.findByText('sql-analysis')).toBeInTheDocument();

        fireEvent.click(mcpTab);
        const retainedAfterSkills = await screen.findByPlaceholderText('my-server');
        expect(retainedAfterSkills).toHaveValue('draft-analytics-mcp');
        expect(retainedAfterSkills).toBeVisible();

        // Round-trip: MCP -> Environment -> MCP also retains the unsaved server draft.
        fireEvent.click(envTab);
        expect(await screen.findByText('Python 环境')).toBeInTheDocument();

        fireEvent.click(mcpTab);
        const retainedAfterEnv = await screen.findByPlaceholderText('my-server');
        expect(retainedAfterEnv).toHaveValue('draft-analytics-mcp');
        expect(retainedAfterEnv).toBeVisible();

        expect(api.getMcpConfigViaRuntime).toHaveBeenCalledTimes(1);
    });

    it('keeps a visible focus-visible outline on the read-only bundled Python executable input', async () => {
        render(<SettingsPanel section="advanced" onOpenDatabaseSettings={vi.fn()} />);

        fireEvent.click(screen.getByRole('tab', { name: '环境' }));
        const input = await screen.findByLabelText('Python 可执行文件');

        expect(input).toHaveAttribute('id', 'settings-python-executable');
        expect(input).toHaveAttribute('readonly');
        expect(input).toHaveClass(
            'read-only:focus-visible:outline-2',
            'read-only:focus-visible:outline-solid',
            'read-only:focus-visible:outline-offset-2',
            'read-only:focus-visible:outline-brand',
        );
    });
});
