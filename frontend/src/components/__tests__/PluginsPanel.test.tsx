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

        fireEvent.click(screen.getByRole('switch', { name: '原始 JSON' }));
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
        fireEvent.click(screen.getByRole('switch', { name: '原始 JSON' }));
        const headersInput = screen.getByLabelText(/请求头|Headers/);
        fireEvent.change(headersInput, { target: { value: '[1, 2]' } });
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));

        await waitFor(() => expect(headersInput).toHaveAttribute('aria-invalid', 'true'));
        const headersErrId = headersInput.getAttribute('aria-describedby');
        expect(headersErrId).toBeTruthy();
        expect(document.getElementById(headersErrId!)).toHaveTextContent(/JSON/);
        expect(api.saveMcpConfigViaRuntime).not.toHaveBeenCalled();
    });

    it('links Installed and Settings tabs to matching tabpanels via aria-controls and aria-labelledby', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');

        const [installedTab, settingsTab] = screen.getAllByRole('tab');
        expect(installedTab).toHaveAttribute('aria-selected', 'true');
        const installedPanel = screen.getByRole('tabpanel');
        expect(installedTab).toHaveAttribute('aria-controls', installedPanel.id);
        expect(document.getElementById(installedTab!.getAttribute('aria-controls')!)).toBe(installedPanel);
        expect(installedPanel).toHaveAttribute('aria-labelledby', installedTab!.id);

        fireEvent.click(settingsTab!);
        expect(settingsTab).toHaveAttribute('aria-selected', 'true');
        const settingsPanel = screen.getByRole('tabpanel');
        expect(settingsTab).toHaveAttribute('aria-controls', settingsPanel.id);
        expect(document.getElementById(settingsTab!.getAttribute('aria-controls')!)).toBe(settingsPanel);
        expect(settingsPanel).toHaveAttribute('aria-labelledby', settingsTab!.id);
    });

    it('preserves unsaved drafts in MCP settings when switching between Settings and Installed tabs', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');

        const [installedTab, settingsTab] = screen.getAllByRole('tab');
        fireEvent.click(settingsTab!);
        fireEvent.click(await screen.findByRole('button', { name: /mine/ }));

        // Edit server name and add a structured header without saving.
        const nameInput = screen.getByLabelText(/名称|Name/) as HTMLInputElement;
        fireEvent.change(nameInput, { target: { value: 'mine-draft' } });
        fireEvent.click(screen.getByRole('button', { name: '添加请求头' }));
        fireEvent.change(screen.getByLabelText('请求头 键名 1'), { target: { value: 'X-Draft' } });
        fireEvent.change(screen.getByLabelText('请求头 键值 1'), { target: { value: '1' } });

        // Switch away to Installed tab and back to Settings tab.
        fireEvent.click(installedTab!);
        expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', installedTab!.id);

        fireEvent.click(settingsTab!);
        expect((screen.getByLabelText(/名称|Name/) as HTMLInputElement).value).toBe('mine-draft');
        expect((screen.getByLabelText('请求头 键名 1') as HTMLInputElement).value).toBe('X-Draft');
        expect((screen.getByLabelText('请求头 键值 1') as HTMLInputElement).value).toBe('1');
    });

    it('supports roving tabIndex and arrow-key selection in the MCP transport radiogroup', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');
        fireEvent.click(screen.getAllByRole('tab')[1]!);

        // Select the custom server ('mine', transport: 'http') to render CustomForm.
        fireEvent.click(await screen.findByRole('button', { name: /mine/ }));

        const radioGroup = await screen.findByRole('radiogroup');
        expect(radioGroup).toHaveAttribute('aria-labelledby', 'mcp-transport-label');

        const [stdioRadio, httpRadio, sseRadio] = screen.getAllByRole('radio');
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
        expect(httpRadio).toHaveAttribute('tabindex', '0');
        expect(stdioRadio).toHaveAttribute('tabindex', '-1');
        expect(sseRadio).toHaveAttribute('tabindex', '-1');

        // ArrowRight moves focus and selection from HTTP to SSE.
        httpRadio!.focus();
        fireEvent.keyDown(httpRadio!, { key: 'ArrowRight' });
        await waitFor(() => expect(sseRadio).toHaveFocus());
        expect(sseRadio).toHaveAttribute('aria-checked', 'true');
        expect(sseRadio).toHaveAttribute('tabindex', '0');
        expect(httpRadio).toHaveAttribute('tabindex', '-1');

        // ArrowDown wraps from SSE to stdio.
        fireEvent.keyDown(sseRadio!, { key: 'ArrowDown' });
        await waitFor(() => expect(stdioRadio).toHaveFocus());
        expect(stdioRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('tabindex', '0');

        // ArrowUp wraps back to SSE, and ArrowLeft moves to HTTP.
        fireEvent.keyDown(stdioRadio!, { key: 'ArrowUp' });
        await waitFor(() => expect(sseRadio).toHaveFocus());
        expect(sseRadio).toHaveAttribute('aria-checked', 'true');

        fireEvent.keyDown(sseRadio!, { key: 'ArrowLeft' });
        await waitFor(() => expect(httpRadio).toHaveFocus());
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
    });

    it('surfaces host stdio policy validation error and disables stdio option when allowCustomStdio is false', async () => {
        const legacyStdio = { name: 'legacy-stdio', enabled: true, transport: 'stdio', command: 'node', args: [], headers: { configured: false, count: 0 }, env: { configured: false, count: 0 } };
        api.getMcpConfigViaRuntime.mockResolvedValue({
            servers: [database, qcc, legacyStdio],
            policy: { allowCustomStdio: false },
        });
        api.getMcpServersViaRuntime.mockResolvedValue([
            { name: 'database', enabled: true, connected: true, toolCount: 4, hostManaged: true },
            { name: 'legacy-stdio', enabled: true, connected: false, toolCount: 0, hostManaged: false, error: 'MCP_CONFIG_INVALID: 当前主机策略已禁用自定义 stdio 插件（legacy-stdio）' },
        ]);
        render(<PluginsPanel tab="MCP" />);
        // Installed tab surfaces the status error for legacy stdio server.
        expect(await screen.findByText(/当前主机策略已禁用自定义 stdio 插件/)).toBeInTheDocument();

        // Settings tab disables stdio radio and shows a clear validation alert when legacy stdio server is selected.
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        fireEvent.click(await screen.findByRole('button', { name: /legacy-stdio/ }));
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/stdio/i);
        const stdioRadio = screen.getByRole('radio', { name: /stdio/i });
        expect(stdioRadio).toBeDisabled();
    });

    it('surfaces mcpArgsInvalid when saving non-string-array MCP server arguments', async () => {
        const customStdio = {
            name: 'mine-stdio',
            enabled: true,
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'demo'],
            headers: { configured: false, count: 0 },
            env: { configured: false, count: 0 },
        };
        api.getMcpConfigViaRuntime.mockResolvedValue({ servers: [database, customStdio] });
        api.getMcpServersViaRuntime.mockResolvedValue([
            { name: 'database', enabled: true, connected: true, toolCount: 4, hostManaged: true },
            { name: 'mine-stdio', enabled: true, connected: true, toolCount: 1, hostManaged: false },
        ]);

        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('mine-stdio');
        fireEvent.click(screen.getAllByRole('tab')[1]!);

        const rawToggle = await screen.findByRole('switch', { name: '原始 JSON' });
        fireEvent.click(rawToggle);
        const argsInput = await screen.findByLabelText('启动参数');
        fireEvent.change(argsInput, { target: { value: '[1, 2]' } });
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('参数必须是字符串数组');
        expect(api.saveMcpConfigViaRuntime).not.toHaveBeenCalled();
    });

    it('clears Connecting badge and shows an inline retryable error when status loading fails', async () => {
        api.getMcpServersViaRuntime.mockRejectedValueOnce(new Error('MCP status endpoint unavailable'));
        render(<PluginsPanel tab="MCP" onOpenDatabaseSettings={vi.fn()} />);

        expect(await screen.findByText('数据库')).toBeInTheDocument();
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('MCP status endpoint unavailable');
        expect(screen.queryByText('连接中')).toBeNull();

        api.getMcpServersViaRuntime.mockResolvedValueOnce([
            { name: 'database', enabled: true, connected: true, toolCount: 4, hostManaged: true },
            { name: 'mine', enabled: true, connected: true, toolCount: 2, hostManaged: false },
        ]);
        fireEvent.click(screen.getByRole('button', { name: '重试' }));
        await waitFor(() => expect(screen.getAllByText('已连接').length).toBeGreaterThan(0));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('edits a custom plugin via structured rows, round-trips with Raw JSON, preserves configured secret counts, and saves cleanly', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        // Select the custom plugin ("mine") in the settings sidebar.
        fireEvent.click(await screen.findByRole('button', { name: /mine/ }));

        // Configured secret badge is preserved in structured mode.
        expect(screen.getByText('已配置（1）')).toBeInTheDocument();

        // Add a structured header key-value row.
        fireEvent.click(screen.getByRole('button', { name: '添加请求头' }));
        fireEvent.change(screen.getByLabelText('请求头 键名 1'), { target: { value: 'X-Workspace' } });
        fireEvent.change(screen.getByLabelText('请求头 键值 1'), { target: { value: 'analytics' } });

        // Switch to Raw JSON and verify round-trip.
        const rawToggle = screen.getByRole('switch', { name: '原始 JSON' });
        fireEvent.click(rawToggle);
        expect(rawToggle).toHaveAttribute('aria-checked', 'true');
        const headersTextarea = screen.getByLabelText('请求头') as HTMLTextAreaElement;
        expect(JSON.parse(headersTextarea.value)).toEqual({ 'X-Workspace': 'analytics' });

        // Edit in Raw JSON and switch back to structured mode.
        fireEvent.change(headersTextarea, { target: { value: '{"Authorization": "Bearer tok"}' } });
        fireEvent.click(rawToggle);
        expect(rawToggle).toHaveAttribute('aria-checked', 'false');
        expect((screen.getByLabelText('请求头 键名 1') as HTMLInputElement).value).toBe('Authorization');
        expect((screen.getByLabelText('请求头 键值 1') as HTMLInputElement).value).toBe('Bearer tok');

        // Switch to stdio to verify structured argument rows.
        fireEvent.click(screen.getByRole('radio', { name: /stdio/ }));
        fireEvent.click(screen.getByRole('button', { name: '添加参数' }));
        fireEvent.change(screen.getByLabelText('启动参数 1'), { target: { value: '-y' } });

        // Save and verify payload.
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));
        await waitFor(() => expect(api.saveMcpConfigViaRuntime).toHaveBeenCalled());
        const saved = api.saveMcpConfigViaRuntime.mock.calls[0]![0] as { servers: Array<Record<string, unknown>> };
        expect(saved.servers[1]).toMatchObject({
            name: 'mine',
            transport: 'stdio',
            args: ['-y'],
            headers: { Authorization: 'Bearer tok' },
        });
    });

    it('preserves empty-string positional arguments when editing structured rows and removes them only on explicit deletion', async () => {
        render(<PluginsPanel tab="MCP" />);
        await screen.findByText('企查查');
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        fireEvent.click(await screen.findByRole('button', { name: /mine/ }));

        // Switch to stdio and enter ["one","","three"] in Raw JSON mode.
        fireEvent.click(screen.getByRole('radio', { name: /stdio/ }));
        const rawToggle = screen.getByRole('switch', { name: '原始 JSON' });
        fireEvent.click(rawToggle);
        fireEvent.change(screen.getByLabelText('启动参数'), { target: { value: '["one","","three"]' } });

        // Switch back to Structured mode, edit only the first argument to -y, and add an untouched placeholder row.
        fireEvent.click(rawToggle);
        expect((screen.getByLabelText('启动参数 1') as HTMLInputElement).value).toBe('one');
        expect((screen.getByLabelText('启动参数 2') as HTMLInputElement).value).toBe('');
        expect((screen.getByLabelText('启动参数 3') as HTMLInputElement).value).toBe('three');

        fireEvent.change(screen.getByLabelText('启动参数 1'), { target: { value: '-y' } });
        fireEvent.click(screen.getByRole('button', { name: '添加参数' }));

        // Save: preserves ["-y", "", "three"] and excludes the untouched placeholder row.
        api.getMcpConfigViaRuntime.mockResolvedValueOnce({
            servers: [database, qcc, { ...custom, transport: 'stdio', args: ['-y', '', 'three'] }],
        });
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));
        await waitFor(() => expect(api.saveMcpConfigViaRuntime).toHaveBeenCalledTimes(1));
        const firstSave = api.saveMcpConfigViaRuntime.mock.calls[0]![0] as { servers: Array<Record<string, unknown>> };
        expect(firstSave.servers[1]).toMatchObject({
            name: 'mine',
            transport: 'stdio',
            args: ['-y', '', 'three'],
        });

        // Explicitly delete the empty-string second row and save again.
        const removeButtons = screen.getAllByRole('button', { name: '删除该行' });
        fireEvent.click(removeButtons[1]!);
        fireEvent.click(screen.getByRole('button', { name: /保存|Save/ }));
        await waitFor(() => expect(api.saveMcpConfigViaRuntime).toHaveBeenCalledTimes(2));
        const secondSave = api.saveMcpConfigViaRuntime.mock.calls[1]![0] as { servers: Array<Record<string, unknown>> };
        expect(secondSave.servers[1]).toMatchObject({
            name: 'mine',
            transport: 'stdio',
            args: ['-y', 'three'],
        });
    });
});
