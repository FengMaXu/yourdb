import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpPluginSupervisor, type McpPluginSupervisor } from "./supervisor.js";
import type { StoredMcpConfig } from "./config.js";
import { databaseHostServer, type McpHostServer, type McpPreset } from "./presets.js";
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

function supervise(initial: unknown, presets: readonly McpPreset[], hostServers: readonly McpHostServer[] = []) {
  let stored: unknown = initial;
  const supervisor = createMcpPluginSupervisor({
    readConfig: async () => stored,
    writeConfig: async (config: StoredMcpConfig) => { stored = config; },
    presets,
    hostServers,
    connectTimeoutMs: 10_000,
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

  it("isolates healthy tool calls and tools() snapshots while an unrelated plugin hangs in test() or restart()", async () => {
    const healthyUrl = await httpEndpoint("ok");
    const sockets = new Set<import("node:net").Socket>();
    const hangingServer = http.createServer((_req, _res) => {
      // Intentionally never respond so the client hits connectTimeoutMs.
    });
    hangingServer.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    servers.push(hangingServer);
    await new Promise<void>((resolve) => hangingServer.listen(0, "127.0.0.1", resolve));
    const hangingUrl = `http://127.0.0.1:${(hangingServer.address() as { port: number }).port}/mcp`;

    let stored: unknown = {
      servers: [
        { name: "healthy", enabled: true, transport: "http", url: healthyUrl, headers: { Authorization: "Bearer ok" } },
        { name: "slow", enabled: true, transport: "http", url: hangingUrl },
      ],
    };
    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => stored,
      writeConfig: async (config: StoredMcpConfig) => { stored = config; },
      presets: [],
      connectTimeoutMs: 1_200,
    });
    supervisors.push(supervisor);

    try {
      expect(await supervisor.test("healthy")).toEqual({ ok: true, message: "已连接，共 3 个工具" });
      // Kick off two concurrent hanging tests on the slow plugin.
      const slow1 = supervisor.test("slow");
      const slow2 = supervisor.test("slow");
      await new Promise((resolve) => setTimeout(resolve, 40));

      const toolsStart = performance.now();
      const tools = await supervisor.tools();
      const toolsElapsed = performance.now() - toolsStart;
      expect(tools.map((tool) => tool.name)).toContain("healthy__echo");
      expect(toolsElapsed).toBeLessThan(300);

      const echo = tools.find((tool) => tool.name === "healthy__echo")!;
      const callStart = performance.now();
      expect(await echo.call({ text: "fast" })).toEqual({ text: "echo:fast", isError: false });
      const callElapsed = performance.now() - callStart;
      expect(callElapsed).toBeLessThan(300);

      const [r1, r2] = await Promise.all([slow1, slow2]);
      expect(r1.ok).toBe(false);
      expect(r2.ok).toBe(false);
    } finally {
      for (const socket of sockets) socket.destroy();
    }
  }, 15_000);

  it("enforces a single combined deadline across connect and listTools", async () => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    let stored: unknown = { servers: [{ name: "stalling", enabled: true, transport: "http", url: "http://127.0.0.1/unused" }] };
    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => stored,
      writeConfig: async (config: StoredMcpConfig) => { stored = config; },
      presets: [],
      connectTimeoutMs: 300,
      createTransport: (): Transport => {
        const transport: Transport = {
          async start() {},
          async send(message: JSONRPCMessage) {
            const req = message as { id?: number; method?: string };
            if (req.method === "initialize" && req.id !== undefined) {
              timers.push(setTimeout(() => {
                transport.onmessage?.({
                  jsonrpc: "2.0",
                  id: req.id!,
                  result: {
                    protocolVersion: "2025-03-26",
                    capabilities: { tools: {} },
                    serverInfo: { name: "stalling", version: "1.0.0" },
                  },
                });
              }, 200));
            }
            // Intentionally never respond to tools/list.
          },
          async close() {
            for (const timer of timers.splice(0)) clearTimeout(timer);
            transport.onclose?.();
          },
        };
        return transport;
      },
    });
    supervisors.push(supervisor);

    const start = performance.now();
    const result = await supervisor.test("stalling");
    const elapsed = performance.now() - start;
    expect(result.ok).toBe(false);
    expect(result.message).toContain("超时");
    // Combined deadline is 300ms (200ms initialize + 100ms remaining for listTools);
    // two separate 300ms timeouts would take >= 500ms.
    expect(elapsed).toBeLessThan(450);
  }, 10_000);

  it("coalesces overlapping config reconciles and runs at most one follow-up pass when config changes mid-flight", async () => {
    let stored: unknown = { servers: [] };
    let readCalls = 0;
    let releaseFirstRead: (() => void) | undefined;
    const firstReadGate = new Promise<void>((resolve) => { releaseFirstRead = resolve; });

    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => {
        readCalls += 1;
        if (readCalls === 1) await firstReadGate;
        return stored;
      },
      writeConfig: async (config: StoredMcpConfig) => { stored = config; },
      presets: [],
      connectTimeoutMs: 1_000,
    });
    supervisors.push(supervisor);

    // 3 overlapping status() calls share a single in-flight readConfig().
    const s1 = supervisor.status();
    const s2 = supervisor.status();
    const s3 = supervisor.status();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(readCalls).toBe(1);

    // Mutate config mid-flight via save(), then fire 2 more overlapping status() calls.
    await supervisor.save({ servers: [{ name: "disabled-one", enabled: false, transport: "stdio", command: process.execPath, args: [] }] });
    const readsAfterSave = readCalls; // 1 (in-flight) + 1 (save's merge read) = 2
    const s4 = supervisor.status();
    const s5 = supervisor.status();

    releaseFirstRead!();
    const results = await Promise.all([s1, s2, s3, s4, s5]);
    // At most one follow-up planConfig() read should have executed for s4 + s5 combined.
    expect(readCalls).toBe(readsAfterSave + 1);
    expect(results[3]).toEqual([{ name: "disabled-one", enabled: false, connected: false, toolCount: 0, hostManaged: false }]);
    expect(results[4]).toEqual([{ name: "disabled-one", enabled: false, connected: false, toolCount: 0, hostManaged: false }]);
  }, 10_000);

  it("shuts down safely during an active connect without leaking clients or allowing new connections", async () => {
    let started = 0;
    let closedCount = 0;
    let stored: unknown = { servers: [{ name: "hanging", enabled: true, transport: "http", url: "http://127.0.0.1/unused" }] };

    const supervisor = createMcpPluginSupervisor({
      readConfig: async () => stored,
      writeConfig: async (config: StoredMcpConfig) => { stored = config; },
      presets: [],
      connectTimeoutMs: 5_000,
      createTransport: (): Transport => {
        const transport: Transport = {
          async start() {
            started += 1;
            await new Promise(() => undefined);
          },
          async send() {},
          async close() {
            closedCount += 1;
            transport.onclose?.();
          },
        };
        return transport;
      },
    });
    supervisors.push(supervisor);

    const pendingTest = supervisor.test("hanging");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(1);

    const closeStart = performance.now();
    await supervisor.close();
    const closeElapsed = performance.now() - closeStart;
    expect(closeElapsed).toBeLessThan(500);
    expect(closedCount).toBeGreaterThanOrEqual(1);

    const testResult = await pendingTest;
    expect(testResult.ok).toBe(false);

    // No new connections may be started after close().
    expect(await supervisor.tools()).toEqual([]);
    expect(started).toBe(1);
  }, 10_000);
});
