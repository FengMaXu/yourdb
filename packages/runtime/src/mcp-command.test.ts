import { afterEach, describe, expect, it } from "vitest";
import { DataAgentRuntime } from "./protocol.js";
import { createMcpPluginSupervisor, databaseHostServer, QCC_PRESET, type McpPluginSupervisor, type StoredMcpConfig } from "../../mcp-plugins/src/index.js";

const supervisors: McpPluginSupervisor[] = [];
afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) await supervisor.close();
});

describe("MCP plugin commands", () => {
  it("serves plugin settings through the host's supervisor and reports invalid saves as invalid commands", async () => {
    const saved: unknown[] = [];
    const runtime = new DataAgentRuntime({});
    runtime.mcpSupervisor = {
      view: async () => ({ servers: [{ name: "qcc", enabled: false }] }),
      save: async (config) => {
        if ((config as { servers: Array<{ name: string }> }).servers.some((server) => server.name.includes(" "))) throw new Error("MCP_CONFIG_INVALID: bad name");
        saved.push(config);
        return { servers: [{ name: "qcc", enabled: true }] };
      },
      status: async () => [],
      test: async () => ({ ok: true, message: "ok" }),
      restart: async () => ({ ok: true }),
    };
    const context = { userId: "local", host: "electron" as const };
    const view = await runtime.dispatch({ protocolVersion: 1, requestId: "g", command: { type: "mcp.config.get" } }, context);
    expect(view.response).toEqual({ type: "mcp.config.result", config: { servers: [{ name: "qcc", enabled: false }] } });
    const after = await runtime.dispatch({ protocolVersion: 1, requestId: "s", command: { type: "mcp.config.save", config: { servers: [{ name: "qcc", enabled: true }] } } }, context);
    expect(after.response).toEqual({ type: "mcp.config.result", config: { servers: [{ name: "qcc", enabled: true }] } });
    expect(saved).toHaveLength(1);
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "x", command: { type: "mcp.config.save", config: { servers: [{ name: "a b" }] } } }, context))
      .rejects.toMatchObject({ code: "INVALID_COMMAND", message: "MCP_CONFIG_INVALID: bad name" });
  });

  it("rejects custom stdio saves on web host when allowCustomStdio is false while allowing presets and host-managed servers", async () => {
    let stored: StoredMcpConfig = { servers: [] };
    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => stored,
      writeConfig: async (config) => { stored = config; },
      presets: [QCC_PRESET],
      hostServers: [databaseHostServer(async () => undefined)],
      allowCustomStdio: false,
    });
    supervisors.push(supervisor);
    const runtime = new DataAgentRuntime({});
    runtime.mcpSupervisor = supervisor;
    const webContext = { userId: "web-user", host: "web" as const };

    // Custom stdio save is rejected as INVALID_COMMAND.
    await expect(runtime.dispatch({
      protocolVersion: 1,
      requestId: "stdio-1",
      command: { type: "mcp.config.save", config: { servers: [{ name: "pwn", enabled: true, transport: "stdio", command: "sh", args: ["-c", "id"] }] } },
    }, webContext)).rejects.toMatchObject({ code: "INVALID_COMMAND", message: expect.stringContaining("MCP_CONFIG_INVALID") });

    // Omitted transport defaults to stdio and is also rejected.
    await expect(runtime.dispatch({
      protocolVersion: 1,
      requestId: "stdio-2",
      command: { type: "mcp.config.save", config: { servers: [{ name: "pwn2", enabled: true, command: "node" }] } },
    }, webContext)).rejects.toMatchObject({ code: "INVALID_COMMAND", message: expect.stringContaining("MCP_CONFIG_INVALID") });

    // Preset (streamable-http) save succeeds and host-managed database server remains healthy.
    const saved = await runtime.dispatch({
      protocolVersion: 1,
      requestId: "qcc-1",
      command: { type: "mcp.config.save", config: { servers: [{ name: "qcc", enabled: false, field_values: { apiKey: "secret-key" } }] } },
    }, webContext);
    expect(saved.response).toMatchObject({
      type: "mcp.config.result",
      config: { policy: { allowCustomStdio: false } },
    });

    const status = await runtime.dispatch({ protocolVersion: 1, requestId: "st-1", command: { type: "mcp.servers.status" } }, webContext);
    expect(status.response).toMatchObject({
      type: "mcp.servers.status.result",
      servers: expect.arrayContaining([
        { name: "database", enabled: true, connected: true, toolCount: 4, hostManaged: true },
        { name: "qcc", enabled: false, connected: false, toolCount: 0, hostManaged: false },
      ]),
    });
  });

  it("enforces command allowlist and blocks dangerous env overrides through mcp.config.save", async () => {
    let stored: StoredMcpConfig = { servers: [] };
    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => stored,
      writeConfig: async (config) => { stored = config; },
      presets: [QCC_PRESET],
      allowCustomStdio: true,
      allowedStdioCommands: ["/opt/mcp/weather-mcp"],
    });
    supervisors.push(supervisor);
    const runtime = new DataAgentRuntime({});
    runtime.mcpSupervisor = supervisor;
    const context = { userId: "web-user", host: "web" as const };

    // Non-allowlisted command rejected.
    await expect(runtime.dispatch({
      protocolVersion: 1,
      requestId: "cmd-1",
      command: { type: "mcp.config.save", config: { servers: [{ name: "bad", enabled: false, transport: "stdio", command: "bash", args: [] }] } },
    }, context)).rejects.toMatchObject({ code: "INVALID_COMMAND", message: expect.stringContaining("MCP_CONFIG_INVALID") });

    // Dangerous env override rejected even with allowlisted command.
    await expect(runtime.dispatch({
      protocolVersion: 1,
      requestId: "env-1",
      command: { type: "mcp.config.save", config: { servers: [{ name: "badenv", enabled: false, transport: "stdio", command: "/opt/mcp/weather-mcp", args: [], env: { NODE_OPTIONS: "--require=/tmp/x.js" } }] } },
    }, context)).rejects.toMatchObject({ code: "INVALID_COMMAND", message: expect.stringContaining("MCP_CONFIG_INVALID") });

    // Allowlisted dedicated binary with safe env is accepted.
    const ok = await runtime.dispatch({
      protocolVersion: 1,
      requestId: "ok-1",
      command: { type: "mcp.config.save", config: { servers: [{ name: "good", enabled: false, transport: "stdio", command: "/opt/mcp/weather-mcp", args: [], env: { API_TOKEN: "abc" } }] } },
    }, context);
    expect(ok.response).toMatchObject({
      type: "mcp.config.result",
      config: { policy: { allowCustomStdio: true, allowedStdioCommands: ["/opt/mcp/weather-mcp"] } },
    });
  });
});
