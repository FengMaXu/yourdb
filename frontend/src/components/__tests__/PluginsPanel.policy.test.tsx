import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DataAgentCommandEnvelope, DataAgentResponseEnvelope } from '@data-agent/contracts';

/**
 * End-to-end frontend regression test:
 * Exercises the REAL runtime-client adapter (`getMcpConfigViaRuntime`) from a `mcp.config.result`
 * envelope through `PluginsPanel` into `McpSettings` without mocking `runtime-client`.
 */
describe('PluginsPanel policy propagation through real runtime-client adapter', () => {
    afterEach(() => {
        delete (window as { dataAgentRuntime?: unknown }).dataAgentRuntime;
        vi.resetModules();
    });

    async function renderWithRuntimeConfig(configPayload: Record<string, unknown>, statuses: Array<Record<string, unknown>> = []) {
        vi.resetModules();
        (window as { dataAgentRuntime?: unknown }).dataAgentRuntime = {
            invokeRuntimeCommand: async (payload: DataAgentCommandEnvelope): Promise<DataAgentResponseEnvelope> => {
                switch (payload.command.type) {
                    case 'mcp.config.get':
                        return {
                            protocolVersion: 1,
                            requestId: payload.requestId,
                            response: { type: 'mcp.config.result', config: configPayload },
                        };
                    case 'mcp.servers.status':
                        return {
                            protocolVersion: 1,
                            requestId: payload.requestId,
                            response: { type: 'mcp.servers.status.result', servers: statuses as never },
                        };
                    case 'skills.list':
                        return {
                            protocolVersion: 1,
                            requestId: payload.requestId,
                            response: { type: 'skills.list.result', skills: [] },
                        };
                    default:
                        throw new Error(`Unexpected command: ${payload.command.type}`);
                }
            },
        };
        const { default: PluginsPanel } = await import('../PluginsPanel');
        return render(<PluginsPanel tab="MCP" />);
    }

    it('propagates allowCustomStdio=false from mcp.config.result through getMcpConfigViaRuntime into McpSettings', async () => {
        const legacyStdio = {
            name: 'legacy-stdio',
            enabled: true,
            transport: 'stdio',
            command: '/opt/mcp/legacy',
            args: [],
            headers: { configured: false, count: 0 },
            env: { configured: false, count: 0 },
        };
        await renderWithRuntimeConfig(
            {
                servers: [legacyStdio],
                policy: { allowCustomStdio: false },
            },
            [
                {
                    name: 'legacy-stdio',
                    enabled: true,
                    connected: false,
                    toolCount: 0,
                    hostManaged: false,
                    error: 'MCP_CONFIG_INVALID: 当前主机策略已禁用自定义 stdio 插件（legacy-stdio）',
                },
            ],
        );

        // Installed tab shows the policy error surfaced from status and links via aria-controls to an existing tabpanel.
        expect(await screen.findByText(/当前主机策略已禁用自定义 stdio 插件/)).toBeInTheDocument();
        const [installedTab, settingsTab] = screen.getAllByRole('tab');
        const installedControlsId = installedTab!.getAttribute('aria-controls');
        expect(installedControlsId).toBeTruthy();
        const installedPanel = document.getElementById(installedControlsId!);
        expect(installedPanel).toBeInTheDocument();
        expect(installedPanel).toHaveAttribute('role', 'tabpanel');
        expect(installedPanel).toHaveAttribute('aria-labelledby', installedTab!.id);

        // Switch to Settings tab: aria-controls points to the mounted settings tabpanel, stdio radio is disabled, and alert banner renders.
        fireEvent.click(settingsTab!);
        const settingsControlsId = settingsTab!.getAttribute('aria-controls');
        expect(settingsControlsId).toBeTruthy();
        const settingsPanel = document.getElementById(settingsControlsId!);
        expect(settingsPanel).toBeInTheDocument();
        expect(settingsPanel).toHaveAttribute('role', 'tabpanel');
        expect(settingsPanel).toHaveAttribute('aria-labelledby', settingsTab!.id);

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/stdio/i);
        expect(screen.getByRole('radio', { name: /stdio/i })).toBeDisabled();

        // Adding a new custom plugin defaults to HTTP when stdio is disabled by policy.
        fireEvent.click(screen.getByRole('button', { name: /^(添加|Add)$/ }));
        const stdioRadio = screen.getByRole('radio', { name: /stdio/i });
        const httpRadio = screen.getByRole('radio', { name: /HTTP/i });
        const sseRadio = screen.getByRole('radio', { name: /SSE/i });
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toBeDisabled();

        // Arrow keys must skip disabled stdio and never select it.
        httpRadio.focus();
        fireEvent.keyDown(httpRadio, { key: 'ArrowLeft' });
        await waitFor(() => expect(sseRadio).toHaveFocus());
        expect(sseRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('aria-checked', 'false');

        fireEvent.keyDown(sseRadio, { key: 'ArrowRight' });
        await waitFor(() => expect(httpRadio).toHaveFocus());
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('aria-checked', 'false');

        fireEvent.keyDown(httpRadio, { key: 'ArrowUp' });
        await waitFor(() => expect(sseRadio).toHaveFocus());
        expect(sseRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('aria-checked', 'false');

        fireEvent.keyDown(sseRadio, { key: 'ArrowDown' });
        await waitFor(() => expect(httpRadio).toHaveFocus());
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('aria-checked', 'false');

        // Clicking disabled stdio also must not select it.
        fireEvent.click(stdioRadio);
        expect(httpRadio).toHaveAttribute('aria-checked', 'true');
        expect(stdioRadio).toHaveAttribute('aria-checked', 'false');
    });

    it('propagates allowedStdioCommands from mcp.config.result through getMcpConfigViaRuntime into McpSettings', async () => {
        const customStdio = {
            name: 'weather',
            enabled: true,
            transport: 'stdio',
            command: '/opt/mcp/weather-mcp',
            args: [],
            headers: { configured: false, count: 0 },
            env: { configured: false, count: 0 },
        };
        await renderWithRuntimeConfig(
            {
                servers: [customStdio],
                policy: { allowCustomStdio: true, allowedStdioCommands: ['/opt/mcp/weather-mcp'] },
            },
            [
                { name: 'weather', enabled: true, connected: true, toolCount: 2, hostManaged: false },
            ],
        );

        await screen.findByText('weather');
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        expect(await screen.findByText(/\/opt\/mcp\/weather-mcp/)).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /stdio/i })).not.toBeDisabled();
    });
});
