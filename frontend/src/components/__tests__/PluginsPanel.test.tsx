import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
    getMcpConfigViaRuntime: vi.fn(),
    getMcpServersViaRuntime: vi.fn(),
    saveMcpConfigViaRuntime: vi.fn(),
    testMcpServerViaRuntime: vi.fn(),
    restartMcpServerViaRuntime: vi.fn(),
    listSkillsViaRuntime: vi.fn(),
}));
vi.mock('../../api/runtime-client', () => api);

import PluginsPanel from '../PluginsPanel';

const qcc = {
    name: 'qcc',
    enabled: false,
    transport: 'streamable-http',
    description: '查询企业工商信息',
    server_type: 'preset',
    preset: {
        id: 'qcc',
        title: '企查查',
        description: '查询企业工商信息',
        fields: [
            { key: 'apiKey', label: 'API Key', kind: 'secret', required: true, configured: true },
            { key: 'groups', label: '数据分组', kind: 'choices', required: true, defaultValue: ['company'], choices: [{ value: 'company', label: '企业信息' }, { value: 'risk', label: '风险信息' }] },
        ],
    },
    field_values: {},
};
const database = {
    name: 'database',
    enabled: true,
    host_managed: true,
    default_enabled: true,
    transport: 'stdio',
    description: '连接业务数据库',
    server_type: 'preset',
    settings_hint: '在「设置 → 数据库」中配置',
    preset: { id: 'database', title: '数据库', description: '连接业务数据库', fields: [] },
};
const custom = { name: 'mine', enabled: true, transport: 'http', url: 'https://x', headers: { configured: true, count: 1 }, env: { configured: false, count: 0 }, args: [] };

describe('PluginsPanel MCP presets', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.getMcpConfigViaRuntime.mockResolvedValue({ servers: [database, qcc, custom] });
        api.getMcpServersViaRuntime.mockResolvedValue([
            { name: 'database', enabled: true, connected: true, toolCount: 4, hostManaged: true },
            { name: 'mine', enabled: true, connected: true, toolCount: 2, hostManaged: false },
        ]);
        api.saveMcpConfigViaRuntime.mockResolvedValue(undefined);
        api.listSkillsViaRuntime.mockResolvedValue([]);
    });

    it('lists the database with its status, without controls while it is connected', async () => {
        render(<PluginsPanel tab="MCP" onOpenDatabaseSettings={vi.fn()} />);
        expect(await screen.findByText('数据库')).toBeInTheDocument();
        await waitFor(() => expect(screen.getAllByText('已连接').length).toBeGreaterThan(0));
        expect(screen.queryByRole('button', { name: '前往配置数据库' })).toBeNull();
        // Plugins are edited in the settings tab, not from their cards.
        expect(screen.queryByRole('button', { name: /编辑|Edit/ })).toBeNull();
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        expect(screen.queryByRole('button', { name: '数据库' })).toBeNull();
    });

    it('offers database settings when the database is not connected', async () => {
        api.getMcpServersViaRuntime.mockResolvedValue([{ name: 'database', enabled: true, connected: false, toolCount: 0, hostManaged: true }]);
        const open = vi.fn();
        render(<PluginsPanel tab="MCP" onOpenDatabaseSettings={open} />);
        fireEvent.click(await screen.findByRole('button', { name: '前往配置数据库' }));
        expect(open).toHaveBeenCalledOnce();
    });

    it('keeps the database status while the list reloads after a save', async () => {
        render(<PluginsPanel tab="MCP" onOpenDatabaseSettings={vi.fn()} />);
        await screen.findByText('企查查');
        await waitFor(() => expect(screen.getAllByText('已连接').length).toBeGreaterThan(0));
        api.getMcpServersViaRuntime.mockReturnValue(new Promise(() => {}));
        fireEvent.click(screen.getAllByRole('button', { name: /启用|Enable/ })[0]!);
        await waitFor(() => expect(api.getMcpConfigViaRuntime).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('button', { name: '前往配置数据库' })).toBeNull();
    });

    it('lists presets by title and enables one without sending masked secrets back', async () => {
        render(<PluginsPanel tab="MCP" />);
        expect(await screen.findByText('企查查')).toBeInTheDocument();
        await waitFor(() => expect(api.getMcpServersViaRuntime).toHaveBeenCalled());
        const enable = screen.getAllByRole('button', { name: /启用|Enable/ })[0]!;
        fireEvent.click(enable);
        await waitFor(() => expect(api.saveMcpConfigViaRuntime).toHaveBeenCalled());
        const saved = api.saveMcpConfigViaRuntime.mock.calls[0]![0] as { servers: Array<Record<string, unknown>> };
        // The database is never part of a plugin save.
        expect(saved.servers.map((server) => server.name)).toEqual(['qcc', 'mine']);
        expect(saved.servers[0]).toEqual({ name: 'qcc', enabled: true, transport: 'streamable-http', field_values: {} });
        // The custom plugin keeps its stored headers: the page sends none.
        expect(saved.servers[1]).not.toHaveProperty('headers');
        expect(saved.servers[1]).not.toHaveProperty('env');
    });

    it('saves a typed key and chosen groups from the preset form', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        const key = await screen.findByLabelText(/API Key/);
        expect(key).toHaveAttribute('type', 'password');
        fireEvent.change(key, { target: { value: 'k-1' } });
        fireEvent.click(screen.getByLabelText('风险信息'));
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));
        await waitFor(() => expect(api.saveMcpConfigViaRuntime).toHaveBeenCalled());
        const saved = api.saveMcpConfigViaRuntime.mock.calls[0]![0] as { servers: Array<Record<string, unknown>> };
        expect(saved.servers[0]).toMatchObject({ name: 'qcc', field_values: { apiKey: 'k-1', groups: ['company', 'risk'] } });
    });

    it('exposes aria-required and aria-describedby help text on preset text and choice fields', async () => {
        const qccWithHelp = {
            ...qcc,
            preset: {
                ...qcc.preset,
                fields: [
                    { key: 'apiKey', label: 'API Key', kind: 'secret', required: true, configured: true, help: '在企查查开放平台获取' },
                    { key: 'groups', label: '数据分组', kind: 'choices', required: true, help: '至少选择一个分组', defaultValue: ['company'], choices: [{ value: 'company', label: '企业信息' }, { value: 'risk', label: '风险信息' }] },
                ],
            },
        };
        api.getMcpConfigViaRuntime.mockResolvedValueOnce({ servers: [database, qccWithHelp, custom] });

        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');
        fireEvent.click(screen.getAllByRole('tab')[1]!);

        const key = await screen.findByLabelText(/API Key/);
        expect(key).toHaveAttribute('required');
        expect(key).toHaveAttribute('aria-required', 'true');
        const keyHelpId = key.getAttribute('aria-describedby');
        expect(keyHelpId).toBeTruthy();
        expect(document.getElementById(keyHelpId!)).toHaveTextContent('在企查查开放平台获取');

        const choiceGroup = screen.getByRole('group', { name: /数据分组/ });
        expect(choiceGroup).toHaveAttribute('aria-required', 'true');
        const choiceHelpId = choiceGroup.getAttribute('aria-describedby');
        expect(choiceHelpId).toBeTruthy();
        expect(document.getElementById(choiceHelpId!)).toHaveTextContent('至少选择一个分组');
    });

    it('links field-level JSON validation errors for args_input, env_input, and headers_input while keeping the top-level alert banner', async () => {
        const stdioCustom = {
            name: 'local-tool',
            enabled: true,
            transport: 'stdio',
            command: 'npx',
            script: '',
            args: [],
            args_input: '',
            env: { configured: false, count: 0 },
            env_input: '',
            headers: { configured: false, count: 0 },
            headers_input: '',
        };
        api.getMcpConfigViaRuntime.mockResolvedValueOnce({ servers: [stdioCustom, custom] });

        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('local-tool');
        fireEvent.click(screen.getAllByRole('tab')[1]!);

        const nameInput = await screen.findByLabelText(/名称|Name/);
        expect(nameInput).toHaveAttribute('aria-required', 'true');

        const argsInput = screen.getByLabelText(/参数|Arguments/);
        const envInput = screen.getByLabelText(/环境变量|Environment/);
        fireEvent.change(argsInput, { target: { value: 'not-json' } });
        fireEvent.change(envInput, { target: { value: '{bad' } });
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));

        // Top-level alert banner remains present alongside field-level errors.
        expect(await screen.findByRole('alert')).toHaveTextContent(/JSON/);
        expect(argsInput).toHaveAttribute('aria-invalid', 'true');
        expect(envInput).toHaveAttribute('aria-invalid', 'true');

        const argsErrId = argsInput.getAttribute('aria-describedby');
        const envErrId = envInput.getAttribute('aria-describedby');
        expect(argsErrId).toBeTruthy();
        expect(envErrId).toBeTruthy();
        expect(document.getElementById(argsErrId!)).toHaveTextContent(/JSON/);
        expect(document.getElementById(envErrId!)).toHaveTextContent(/JSON/);

        // Fixing args_input clears its inline error immediately.
        fireEvent.change(argsInput, { target: { value: '["-y", "pkg"]' } });
        expect(argsInput).not.toHaveAttribute('aria-invalid');

        // Switch to HTTP custom server and validate headers_input + required url.
        fireEvent.click(screen.getByRole('button', { name: /mine/ }));
        const urlInput = await screen.findByLabelText(/URL/);
        expect(urlInput).toHaveAttribute('aria-required', 'true');
        const headersInput = screen.getByLabelText(/请求头|Headers/);
        fireEvent.change(headersInput, { target: { value: '[1, 2]' } });
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));

        await waitFor(() => expect(headersInput).toHaveAttribute('aria-invalid', 'true'));
        const headersErrId = headersInput.getAttribute('aria-describedby');
        expect(headersErrId).toBeTruthy();
        expect(document.getElementById(headersErrId!)).toHaveTextContent(/JSON/);
        expect(api.saveMcpConfigViaRuntime).not.toHaveBeenCalled();
    });
});
