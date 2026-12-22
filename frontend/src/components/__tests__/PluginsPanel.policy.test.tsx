import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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

        // Installed tab shows the policy error surfaced from status.
        expect(await screen.findByText(/当前主机策略已禁用自定义 stdio 插件/)).toBeInTheDocument();

        // Switch to Settings tab: stdio radio is disabled and alert banner renders.
        fireEvent.click(screen.getAllByRole('tab')[1]!);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(/stdio/i);
        expect(screen.getByRole('radio', { name: /stdio/i })).toBeDisabled();

        // Adding a new custom plugin defaults to HTTP when stdio is disabled by policy.
        fireEvent.click(screen.getByRole('button', { name: /^(添加|Add)$/ }));
        expect(screen.getByRole('radio', { name: /HTTP/i })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('radio', { name: /stdio/i })).toBeDisabled();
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
