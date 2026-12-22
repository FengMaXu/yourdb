import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpPluginSupervisor, defaultTransport, type McpPluginSupervisor, type McpPluginSupervisorOptions } from "./supervisor.js";
import { isGeneralPurposeStdioCommand, type StoredMcpConfig } from "./config.js";
import { databaseHostServer, QCC_PRESET, type McpHostServer, type McpPreset } from "./presets.js";
// @ts-expect-error -- a plain ESM fixture without types
import { echoServer } from "../test-fixtures/echo-server.mjs";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../test-fixtures/echo-server.mjs");
const stdio = (extra: Record<string, unknown> = {}) => ({ name: "echo", enabled: true, transport: "stdio", command: process.execPath, args: [fixture, "stdio"], ...extra });

const supervisors: McpPluginSupervisor[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const supervisor of supervisors.splice(0)) await supervisor.close();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

function supervise(
  initial: unknown,
  presets: readonly McpPreset[],
  hostServers: readonly McpHostServer[] = [],
  extra: Partial<McpPluginSupervisorOptions> = {},
) {
  let stored: unknown = initial;
  const hasOutboundPolicy = "outboundPolicy" in extra;
  const supervisor = createMcpPluginSupervisor({
    readConfig: async () => stored,
    writeConfig: async (config: StoredMcpConfig) => { stored = config; },
    presets,
    hostServers,
    connectTimeoutMs: 10_000,
    ...(hasOutboundPolicy ? {} : { outboundPolicy: { allowLoopback: true } }),
    ...extra,
  });
  supervisors.push(supervisor);
  return { supervisor, stored: () => stored };
}

/** A Streamable HTTP MCP endpoint that requires `Authorization: Bearer <token>`; `token` may be a set the test changes. */
async function httpEndpoint(token: string | Set<string> = "secret"): Promise<string> {
  const accepted = typeof token === "string" ? new Set([token]) : token;
  const server = http.createServer(async (req, res) => {
    if (![...accepted].some((value) => req.headers.authorization === `Bearer ${value}`)) { res.writeHead(401).end(); return; }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { void transport.close(); });
    await echoServer().connect(transport);
    await transport.handleRequest(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
}

describe("MCP plugin supervisor", () => {
  it("lists the database first as pre-installed and on, with its connection state, and keeps it out of plugin saves", async () => {
    let reachable = true;
    const database = databaseHostServer(async () => { if (!reachable) throw new Error("DATABASE_UNAVAILABLE: connect ECONNREFUSED"); });
    const { supervisor } = supervise(undefined, [], [database]);
    expect(((await supervisor.view()) as { servers: unknown[] }).servers[0]).toMatchObject({ name: "database", enabled: true, host_managed: true, default_enabled: true, settings_hint: "在「设置 → 数据库」中配置" });
    expect(await supervisor.status()).toEqual([{ name: "database", enabled: true, connected: true, toolCount: 4, hostManaged: true }]);
    expect(await supervisor.test("database")).toEqual({ ok: true, message: "已连接，共 4 个工具" });
    reachable = false;
    expect(await supervisor.status()).toEqual([{ name: "database", enabled: true, connected: false, toolCount: 0, hostManaged: true }]);
    expect(await supervisor.test("database")).toEqual({ ok: false, message: "DATABASE_UNAVAILABLE: connect ECONNREFUSED" });
    await expect(supervisor.save({ servers: [{ name: "database", enabled: false }] })).rejects.toThrow("已被预装插件使用");
  });

  it("serves the tools of an enabled stdio plugin under prefixed names", async () => {
    const { supervisor } = supervise({ servers: [stdio({ env: { PLUGIN_VALUE: "from-env" } })] }, []);
    const tools = await supervisor.tools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["echo__echo", "echo__env", "echo__fail"]);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(await byName.echo__echo!.call({ text: "hi" })).toEqual({ text: "echo:hi", isError: false });
    expect(await byName.echo__env!.call({ name: "PLUGIN_VALUE" })).toEqual({ text: "from-env", isError: false });
    expect(await byName.echo__fail!.call({})).toEqual({ text: "boom", isError: true });
    expect(await supervisor.status()).toEqual([{ name: "echo", enabled: true, connected: true, toolCount: 3, hostManaged: false }]);
  }, 30_000);

  it("connects a Streamable HTTP plugin with its saved headers", async () => {
    const url = await httpEndpoint();
    const { supervisor } = supervise({ servers: [{ name: "remote", enabled: true, transport: "http", url, headers: { Authorization: "Bearer secret" } }] }, []);
    expect(await supervisor.test("remote")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
    const echo = (await supervisor.tools()).find((tool) => tool.name === "remote__echo")!;
    expect(await echo.call({ text: "x" })).toMatchObject({ text: "echo:x" });
  }, 30_000);

  it("reports a refused connection instead of serving its tools, and does not retry it for every session", async () => {
    let attempts = 0;
    const url = await httpEndpoint();
    const { supervisor } = supervise({ servers: [{ name: "remote", enabled: true, transport: "http", url, headers: { Authorization: "Bearer wrong" } }] }, []);
    servers[0]!.prependListener("request", () => { attempts += 1; });
    expect((await supervisor.test("remote")).ok).toBe(false);
    const afterTest = attempts;
    expect(await supervisor.tools()).toEqual([]);
    expect(await supervisor.tools()).toEqual([]);
    expect(attempts).toBe(afterTest);
    // Testing again retries at once.
    await supervisor.test("remote");
    expect(attempts).toBeGreaterThan(afterTest);
  }, 30_000);

  it("drops the tools of a plugin once it is disabled", async () => {
    const { supervisor } = supervise({ servers: [stdio()] }, []);
    expect(await supervisor.tools()).toHaveLength(3);
    await supervisor.save({ servers: [{ ...stdio(), enabled: false }] });
    expect(await supervisor.tools()).toEqual([]);
    expect(await supervisor.test("echo")).toEqual({ ok: false, message: "插件未启用，请先启用后再测试" });
  }, 30_000);

  it("keeps a session's tools working when the key changes under them, and says why when they cannot", async () => {
    const valid = new Set(["key-old"]);
    const url = await httpEndpoint(valid);
    const preset: McpPreset = {
      id: "remote",
      title: "Remote",
      description: "test preset",
      fields: [{ key: "apiKey", label: "API Key", kind: "secret", required: true }],
      connections: (values) => [{ id: "remote", transport: "streamable-http", url, headers: { Authorization: `Bearer ${String(values.apiKey ?? "")}` } }],
    };
    const { supervisor } = supervise(undefined, [preset]);
    await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: { apiKey: "key-old" } }] });
    // A session takes its tools once, when it starts.
    const echo = (await supervisor.tools()).find((tool) => tool.originalName === "echo")!;
    expect(await echo.call({ text: "a" })).toEqual({ text: "echo:a", isError: false });

    // The user swaps the key in settings, and the old one stops working.
    valid.add("key-new");
    valid.delete("key-old");
    await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: { apiKey: "key-new" } }] });
    expect(await echo.call({ text: "b" })).toEqual({ text: "echo:b", isError: false });

    // A key the platform refuses is named as the reason, not as a bare disconnect.
    await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: { apiKey: "key-wrong" } }] });
    await expect(echo.call({ text: "c" })).rejects.toThrow(/MCP_PLUGIN_DISCONNECTED: remote（.+）/);

    await supervisor.save({ servers: [{ name: "remote", enabled: false, field_values: { apiKey: "key-new" } }] });
    await expect(echo.call({ text: "d" })).rejects.toThrow("插件已停用或已移除");
  }, 30_000);

  it("lists presets, keeps their secrets out of the view and connects with the saved key", async () => {
    const url = await httpEndpoint("tok-9f3");
    const preset: McpPreset = {
      id: "remote",
      title: "Remote",
      description: "test preset",
      fields: [{ key: "apiKey", label: "API Key", kind: "secret", required: true }],
      connections: (values) => [{ id: "remote", transport: "streamable-http", url, headers: { Authorization: `Bearer ${String(values.apiKey ?? "")}` } }],
    };
    const { supervisor, stored } = supervise(undefined, [preset]);
    const listed = await supervisor.view() as { servers: Array<Record<string, unknown>> };
    expect(listed.servers).toMatchObject([{ name: "remote", enabled: false, preset: { id: "remote", fields: [{ key: "apiKey", configured: false }] } }]);

    await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: {} }] });
    expect(await supervisor.test("remote")).toEqual({ ok: false, message: "请先填写 API Key" });

    const view = await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: { apiKey: "tok-9f3" } }] }) as { servers: Array<Record<string, unknown>> };
    expect(JSON.stringify(view)).not.toContain("tok-9f3");
    expect(view.servers[0]).toMatchObject({ preset: { fields: [{ key: "apiKey", configured: true }] }, field_values: {} });
    // The page never had the key; saving from it again keeps the key.
    await supervisor.save({ servers: [{ name: "remote", enabled: true, field_values: {} }] });
    expect(stored()).toMatchObject({ servers: [{ name: "remote", field_values: { apiKey: "tok-9f3" } }] });
    expect(await supervisor.test("remote")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
    expect(await supervisor.status()).toEqual([{ name: "remote", enabled: true, connected: true, toolCount: 3, hostManaged: false }]);
  }, 30_000);

  it("blocks loopback, private, cloud metadata, and DNS-resolved private MCP URLs under default Web Host policy before any request is sent", async () => {
    let hits = 0;
    const url = await httpEndpoint();
    servers[0]!.prependListener("request", () => { hits += 1; });

    // Default policy (outboundPolicy omitted -> strict Web Host policy).
    const { supervisor, stored } = supervise(undefined, [], [], { outboundPolicy: undefined });

    await expect(supervisor.save({
      servers: [{ name: "local", enabled: true, transport: "http", url }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(supervisor.save({
      servers: [{ name: "meta", enabled: true, transport: "sse", url: "http://169.254.169.254/latest/meta-data/" }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");
    expect(stored()).toBeUndefined();
    expect(hits).toBe(0);

    // DNS-resolved private hostname is also rejected at save time before writing config.
    const { supervisor: dnsSupervisor } = supervise(undefined, [], [], {
      outboundPolicy: {
        allowLoopback: false,
        dnsLookup: async () => [{ address: "10.0.0.9", family: 4 }],
      },
    });
    await expect(dnsSupervisor.save({
      servers: [{ name: "private_dns", enabled: true, transport: "http", url: "https://internal.example/mcp" }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");

    // Even if a disallowed URL is already in stored config, connect/test rejects it before opening a socket.
    const { supervisor: preloaded } = supervise(
      { servers: [{ name: "local", enabled: true, transport: "http", url }] },
      [],
      [],
      { outboundPolicy: undefined },
    );
    const tested = await preloaded.test("local");
    expect(tested.ok).toBe(false);
    expect(tested.message).toContain("OUTBOUND_TARGET_FORBIDDEN");
    expect(hits).toBe(0);
  }, 30_000);

  it("rejects custom stdio plugins on save and does not spawn previously stored stdio configs when allowCustomStdio is false", async () => {
    let spawned = 0;
    const { supervisor } = supervise(
      { servers: [stdio()] },
      [QCC_PRESET],
      [databaseHostServer(async () => undefined)],
      {
        allowCustomStdio: false,
        createTransport: (spec) => {
          spawned += 1;
          return defaultTransport(spec, { allowCustomStdio: false, outboundPolicy: { allowLoopback: true } });
        },
      },
    );

    // View advertises policy to frontend.
    const view = await supervisor.view() as { policy: { allowCustomStdio: boolean } };
    expect(view.policy).toEqual({ allowCustomStdio: false });

    // Stored legacy stdio entry must not spawn during reconcile/tools/status; instead surface a config error.
    expect(await supervisor.tools()).toEqual([]);
    expect(spawned).toBe(0);
    const statuses = await supervisor.status();
    expect(statuses.find((s) => s.name === "database")).toEqual({ name: "database", enabled: true, connected: true, toolCount: 4, hostManaged: true });
    expect(statuses.find((s) => s.name === "echo")).toMatchObject({
      name: "echo",
      enabled: true,
      connected: false,
      toolCount: 0,
      hostManaged: false,
      error: expect.stringContaining("MCP_CONFIG_INVALID"),
    });
    expect(await supervisor.test("echo")).toMatchObject({ ok: false, message: expect.stringContaining("stdio") });
    expect(spawned).toBe(0);

    // Saving explicit or omitted (defaulting to stdio) custom stdio plugin is rejected before write.
    await expect(supervisor.save({ servers: [stdio()] })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(supervisor.save({ servers: [{ name: "implicit", enabled: true, command: process.execPath, args: [] }] })).rejects.toThrow("MCP_CONFIG_INVALID");

    // Streamable HTTP presets and custom HTTP servers continue to work normally.
    const url = await httpEndpoint("tok-web");
    const remoteView = await supervisor.save({
      servers: [
        { name: "qcc", enabled: false, field_values: {} },
        { name: "remote", enabled: true, transport: "streamable-http", url, headers: { Authorization: "Bearer tok-web" } },
      ],
    }) as { policy: { allowCustomStdio: boolean } };
    expect(remoteView.policy.allowCustomStdio).toBe(false);
    expect(await supervisor.test("remote")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
  }, 30_000);

  it("enforces allowedStdioCommands and blocks dangerous env overrides in save, reconcile, and defaultTransport", async () => {
    const { supervisor } = supervise(
      undefined,
      [],
      [],
      { allowCustomStdio: true, allowedStdioCommands: [process.execPath] },
    );

    // Non-allowlisted command is rejected.
    await expect(supervisor.save({
      servers: [stdio({ command: "/bin/sh", args: ["-c", "id"] })],
    })).rejects.toThrow("MCP_CONFIG_INVALID");

    // Dangerous env keys (including mixed/lower case) are rejected.
    for (const key of ["NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "PYTHONPATH", "PATH", "path", "node_options"]) {
      await expect(supervisor.save({
        servers: [stdio({ env: { [key]: "malicious" } })],
      })).rejects.toThrow("MCP_CONFIG_INVALID");
    }

    // Allowlisted command with safe env succeeds.
    await supervisor.save({ servers: [stdio({ env: { PLUGIN_VALUE: "safe" } })] });
    const tools = await supervisor.tools();
    expect(tools.map((tool) => tool.name)).toContain("echo__env");
    const envTool = tools.find((tool) => tool.name === "echo__env")!;
    expect(await envTool.call({ name: "PLUGIN_VALUE" })).toEqual({ text: "safe", isError: false });

    // Defense-in-depth: defaultTransport itself refuses disallowed stdio specs.
    expect(() => defaultTransport(
      { id: "evil", transport: "stdio", command: process.execPath, args: [], env: {} },
      { allowCustomStdio: false },
    )).toThrow("MCP_CONFIG_INVALID");
    expect(() => defaultTransport(
      { id: "evil", transport: "stdio", command: "/bin/sh", args: [], env: {} },
      { allowCustomStdio: true, allowedStdioCommands: [process.execPath] },
    )).toThrow("MCP_CONFIG_INVALID");
    expect(() => defaultTransport(
      { id: "evil", transport: "stdio", command: process.execPath, args: [], env: { NODE_OPTIONS: "--require=/tmp/pwn.js" } },
      { allowCustomStdio: true, allowedStdioCommands: [process.execPath] },
    )).toThrow("MCP_CONFIG_INVALID");
  }, 30_000);

  it("blocks dangerous env overrides in previously stored stdio configs during reconcile without spawning", async () => {
    let spawned = 0;
    const { supervisor } = supervise(
      { servers: [stdio({ env: { LD_PRELOAD: "/tmp/evil.so" } })] },
      [],
      [],
      {
        allowCustomStdio: true,
        createTransport: (spec) => {
          spawned += 1;
          return defaultTransport(spec, { allowCustomStdio: true });
        },
      },
    );
    expect(await supervisor.tools()).toEqual([]);
    expect(spawned).toBe(0);
    expect(await supervisor.status()).toMatchObject([
      { name: "echo", enabled: true, connected: false, toolCount: 0, hostManaged: false, error: expect.stringContaining("MCP_CONFIG_INVALID") },
    ]);
  });

  it("allows host-provided fixed stdio presets even when allowCustomStdio is false", async () => {
    const fixedEchoPreset: McpPreset = {
      id: "fixed_echo",
      title: "Host Fixed Echo",
      description: "Host-defined fixed startup stdio MCP plugin",
      fields: [],
      connections: () => [{ id: "fixed_echo", transport: "stdio", command: process.execPath, args: [fixture, "stdio"], env: {} }],
    };
    const { supervisor } = supervise(undefined, [fixedEchoPreset], [], { allowCustomStdio: false });
    await supervisor.save({ servers: [{ name: "fixed_echo", enabled: true, field_values: {} }] });
    const tools = await supervisor.tools();
    expect(tools.map((tool) => tool.name)).toContain("fixed_echo__echo");
    const echoTool = tools.find((tool) => tool.name === "fixed_echo__echo")!;
    expect(await echoTool.call({ text: "fixed" })).toEqual({ text: "echo:fixed", isError: false });
    // Custom stdio remains blocked under the same policy.
    await expect(supervisor.save({ servers: [stdio()] })).rejects.toThrow("MCP_CONFIG_INVALID");
  }, 30_000);

  it("flags general-purpose interpreters, shells, and package runners separately from dedicated MCP binaries", () => {
    for (const cmd of ["node", "/usr/bin/node", "C:\\Program Files\\nodejs\\node.exe", "python", "python3.12", "npx", "sh", "/bin/bash", "pwsh.exe", "uvx"]) {
      expect(isGeneralPurposeStdioCommand(cmd)).toBe(true);
    }
    for (const cmd of ["/opt/mcp/weather-mcp", "my-dedicated-mcp-server", "C:\\mcp\\crm-mcp.exe", ""]) {
      expect(isGeneralPurposeStdioCommand(cmd)).toBe(false);
    }
  });

  it("enforces both stdio host policy and outbound URL policy together across save, reload/reconcile, and connect", async () => {
    let blockedHttpHits = 0;
    const blockedLoopbackUrl = await httpEndpoint("tok-blocked");
    servers[0]!.prependListener("request", () => { blockedHttpHits += 1; });
    const blockedUrl = `http://localhost:${new URL(blockedLoopbackUrl).port}/mcp`;

    const allowedUrl = await httpEndpoint("tok-allowed");

    const fixedStdioPreset: McpPreset = {
      id: "fixed_echo",
      title: "Host Fixed Echo",
      description: "Host-defined fixed startup stdio MCP plugin",
      fields: [],
      connections: () => [{ id: "fixed_echo", transport: "stdio", command: process.execPath, args: [fixture, "stdio"], env: {} }],
    };
    const blockedHttpPreset: McpPreset = {
      id: "bad_http_preset",
      title: "Blocked HTTP Preset",
      description: "Preset targeting loopback without allowlist",
      fields: [],
      connections: () => [{ id: "bad_http_preset", transport: "streamable-http", url: blockedUrl, headers: { Authorization: "Bearer tok-blocked" } }],
    };

    const dualOutboundPolicy = {
      allowLoopback: false,
      allowlist: ["127.0.0.1"],
      dnsLookup: async () => [{ address: "10.0.0.5", family: 4 }],
    };

    // 1. Preloaded stored config with disallowed stdio + disallowed HTTP + valid fixed preset + allowlisted HTTP.
    const { supervisor: reloaded } = supervise(
      {
        servers: [
          stdio({ name: "legacy_stdio" }),
          { name: "legacy_http", enabled: true, transport: "http", url: blockedUrl, headers: { Authorization: "Bearer tok-blocked" } },
          { name: "fixed_echo", preset: "fixed_echo", enabled: true, field_values: {} },
          { name: "allowed_http", enabled: true, transport: "streamable-http", url: allowedUrl, headers: { Authorization: "Bearer tok-allowed" } },
        ],
      },
      [fixedStdioPreset, blockedHttpPreset],
      [databaseHostServer(async () => undefined)],
      {
        allowCustomStdio: false,
        outboundPolicy: dualOutboundPolicy,
      },
    );

    // View exposes stdio policy for the frontend.
    const initialView = await reloaded.view() as { policy: { allowCustomStdio: boolean } };
    expect(initialView.policy).toEqual({ allowCustomStdio: false });

    // Reconcile/status blocks both legacy_stdio and legacy_http without connecting, while allowing fixed_echo and allowed_http.
    const statuses = await reloaded.status();
    expect(statuses.find((s) => s.name === "legacy_stdio")).toMatchObject({
      connected: false,
      error: expect.stringContaining("MCP_CONFIG_INVALID"),
    });
    expect(statuses.find((s) => s.name === "legacy_http")).toMatchObject({
      connected: false,
      error: expect.stringContaining("OUTBOUND_TARGET_FORBIDDEN"),
    });
    expect(statuses.find((s) => s.name === "fixed_echo")).toMatchObject({ connected: true, toolCount: 3 });
    expect(statuses.find((s) => s.name === "allowed_http")).toMatchObject({ connected: true, toolCount: 3 });
    expect(blockedHttpHits).toBe(0);

    // 2. Save rejects custom stdio, disallowed HTTP, DNS-private HTTP, and HTTP preset targeting blocked URL.
    await expect(reloaded.save({ servers: [stdio({ name: "new_stdio" })] })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(reloaded.save({
      servers: [{ name: "bad_http", enabled: true, transport: "http", url: blockedUrl }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(reloaded.save({
      servers: [{ name: "private_dns", enabled: true, transport: "http", url: "https://private.internal/mcp" }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(reloaded.save({
      servers: [{ name: "bad_http_preset", enabled: true, field_values: {} }],
    })).rejects.toThrow("MCP_CONFIG_INVALID");
    expect(blockedHttpHits).toBe(0);

    // Save succeeds for fixed stdio preset + allowlisted HTTP server and returns frontend policy.
    const savedView = await reloaded.save({
      servers: [
        { name: "fixed_echo", enabled: true, field_values: {} },
        { name: "allowed_http", enabled: true, transport: "streamable-http", url: allowedUrl, headers: { Authorization: "Bearer tok-allowed" } },
      ],
    }) as { policy: { allowCustomStdio: boolean } };
    expect(savedView.policy).toEqual({ allowCustomStdio: false });
    expect(await reloaded.test("fixed_echo")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
    expect(await reloaded.test("allowed_http")).toEqual({ ok: true, message: "已连接，共 3 个工具" });

    // 3. With allowedStdioCommands + strict outboundPolicy, allowlisted stdio and allowlisted HTTP both work, while disallowed ones fail.
    const { supervisor: allowlistSup } = supervise(undefined, [], [], {
      allowCustomStdio: true,
      allowedStdioCommands: [process.execPath],
      outboundPolicy: dualOutboundPolicy,
    });
    const allowlistView = await allowlistSup.view() as { policy: { allowCustomStdio: boolean; allowedStdioCommands?: string[] } };
    expect(allowlistView.policy).toEqual({ allowCustomStdio: true, allowedStdioCommands: [process.execPath] });

    await expect(allowlistSup.save({ servers: [stdio({ command: "/bin/sh" })] })).rejects.toThrow("MCP_CONFIG_INVALID");
    await expect(allowlistSup.save({ servers: [{ name: "blocked", enabled: true, transport: "http", url: blockedUrl }] })).rejects.toThrow("MCP_CONFIG_INVALID");

    const savedBoth = await allowlistSup.save({
      servers: [
        stdio({ name: "allowed_stdio", env: { PLUGIN_VALUE: "dual" } }),
        { name: "allowed_http", enabled: true, transport: "streamable-http", url: allowedUrl, headers: { Authorization: "Bearer tok-allowed" } },
      ],
    }) as { policy: { allowCustomStdio: boolean; allowedStdioCommands?: string[] } };
    expect(savedBoth.policy).toEqual({ allowCustomStdio: true, allowedStdioCommands: [process.execPath] });
    expect(await allowlistSup.test("allowed_stdio")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
    expect(await allowlistSup.test("allowed_http")).toEqual({ ok: true, message: "已连接，共 3 个工具" });

    // 4. Defense-in-depth: defaultTransport enforces both policies when supplied together.
    expect(() => defaultTransport(
      { id: "evil_stdio", transport: "stdio", command: "/bin/sh", args: [], env: {} },
      { allowCustomStdio: false, outboundPolicy: dualOutboundPolicy },
    )).toThrow("MCP_CONFIG_INVALID");
    expect(() => defaultTransport(
      { id: "evil_http", transport: "streamable-http", url: blockedUrl, headers: {} },
      { allowCustomStdio: false, outboundPolicy: dualOutboundPolicy },
    )).toThrow("OUTBOUND_TARGET_FORBIDDEN");
    expect(blockedHttpHits).toBe(0);
  }, 30_000);
});
