import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createRuntimeServer } from "./index.js";
import { createHostTesters } from "./host-testers.js";
import { createConfiguredQueryExecutor, resolveWebHostOutboundPolicy, resolveWebHostSqlitePolicy, type DatabaseServers } from "@data-agent/database";
import { createMcpPluginSupervisor, databaseHostServer } from "../../../packages/mcp-plugins/src/index.js";
import { createDataAgentApplication } from "@data-agent/runtime";
import { DataAgentRuntime, MetadataStore } from "@data-agent/runtime/testing";
import { PiJsonlSessionStore } from "../../../packages/runtime/src/session-store.js";

describe("Web Application Host end-to-end", () => {
  let app: Awaited<ReturnType<typeof createRuntimeServer>>;
  let root = "";
  let token = "";

  const command = (type: string, extra: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: { protocolVersion: 1, requestId: `req-${Date.now()}-${Math.random()}`, command: { type, ...extra } },
    });

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "e2e-web-"));
    const metadata = new MetadataStore(path.join(root, "metadata.db"));
    const knowledgeRoot = path.join(root, "knowledge");
    await mkdir(knowledgeRoot, { recursive: true });
    const sessions = new PiJsonlSessionStore(path.join(root, "sessions"));
    const runtime = new DataAgentRuntime({ metadata, sessions, knowledgeRoot, agent: { prompt: async () => ({ operationId: "test-operation" }), getTranscript: async () => [] } } as never);
    app = await createRuntimeServer(runtime);
    await app.ready();
  });

  it("covers auth, tasks, sessions, knowledge, and config", async () => {
    // auth
    await app.inject({ method: "POST", url: "/auth/register", payload: { username: "alice", password: "secret123" } });
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "alice", password: "secret123" } });
    expect(login.statusCode).toBe(200);
    const loginPayload = login.json() as { user: unknown; token: string };
    expect(loginPayload.user).toBeTruthy();
    token = loginPayload.token;

    // task + session lifecycle
    const created = await command("task.create", { name: "E2E" });
    const taskId = created.json().response.item.id;
    const sessionCreated = await command("session.create", { taskId, name: "S1" });
    expect(sessionCreated.json().response.type).toBe("mutation.result");
    const sessionId = sessionCreated.json().response.item.id;
    const listed = await command("task.list");
    expect(listed.json().response.items.some((item: { id: string }) => item.id === taskId)).toBe(true);

    // transcript projection (empty but valid)
    const transcript = await command("session.transcript", { sessionId });
    if (!transcript.json().response) console.error("E2E-DEBUG2", JSON.stringify(transcript.json()));
    expect(transcript.json().response).toMatchObject({ type: "session.transcript.result", messages: [] });

    // knowledge list + save + search
    const saved = await command("knowledge.save", { path: "docs/note.md", content: "# note\nhello world" });
    if (!saved.json().response) console.error("DEBUG3", JSON.stringify(saved.json()));
    expect(saved.json().response).toMatchObject({ type: "knowledge.save.result" });
    const knowledgeList = await command("knowledge.list");
    expect(knowledgeList.json().response.files.some((f: { path: string }) => f.path === "docs/note.md")).toBe(true);

    // settings round-trip
    await command("config.save", { patch: { mysql_host: "localhost" } });
    const cfg = await command("config.get");
    expect(cfg.json().response.config.mysql_host).toBe("localhost");

    // skills listing
    const skills = await command("skills.list");
    expect(skills.json().response.type).toBe("skills.list.result");

    // mcp config round-trip
    await command("mcp.config.save", { config: { servers: [] } });
    const mcpcfg = await command("mcp.config.get");
    expect(mcpcfg.json().response.config).toEqual({ servers: [] });

  });

  afterAll(async () => {
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true }).catch(() => {});
  });

  it("confines Web Host SQLite connections across db.test, config.save, queryExecutor, and db.sample", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "e2e-web-sqlite-policy-"));
    const dataRoot = path.join(tempRoot, "data");
    const databasesDir = path.join(dataRoot, "databases");
    const outsideDir = path.join(tempRoot, "outside");
    await Promise.all([
      mkdir(databasesDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ]);

    const allowedDbPath = path.join(databasesDir, "sales.sqlite");
    const canaryDbPath = path.join(outsideDir, "canary.sqlite");
    for (const filePath of [allowedDbPath, canaryDbPath]) {
      const seed = new DatabaseSync(filePath);
      seed.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, secret TEXT); INSERT INTO items VALUES (1, 'ok');");
      seed.close();
    }

    const sqliteCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/mcp-sqlite/dist/cli.js");
    const databaseServers: DatabaseServers = {
      mysql: { command: process.execPath, args: [] },
      postgres: { command: process.execPath, args: [] },
      sqlite: { command: process.execPath, args: [sqliteCli] },
    };
    const sqlitePolicy = resolveWebHostSqlitePolicy(dataRoot, {});
    const outboundPolicy = resolveWebHostOutboundPolicy({});
    let application!: Awaited<ReturnType<typeof createDataAgentApplication>>;
    const queryExecutor = createConfiguredQueryExecutor({
      readSettings: () => application.getConfig("ui.settings"),
      servers: databaseServers,
      sqlitePolicy,
      outboundPolicy,
    });
    application = await createDataAgentApplication({
      dataRoot,
      host: "web",
      sqlitePolicy,
      queryExecutor: () => queryExecutor.resolve(),
      systemPrompt: "Test",
      resolveProfile: () => ({ provider: "openai", model: "test" }),
    });
    application.setHostTesters(createHostTesters({ databaseServers, sqlitePolicy, outboundPolicy }));
    const mcpPlugins = createMcpPluginSupervisor({
      readConfig: () => application.getConfig("mcp.config"),
      writeConfig: (config) => application.setConfig("mcp.config", config),
      hostServers: [databaseHostServer(() => queryExecutor.check())],
      outboundPolicy,
      allowCustomStdio: false,
    });
    application.setMcpPlugins(mcpPlugins);
    const webApp = await createRuntimeServer(application);
    await webApp.ready();

    try {
      await webApp.inject({ method: "POST", url: "/auth/register", payload: { username: "bob", password: "secret123" } });
      const login = await webApp.inject({ method: "POST", url: "/auth/login", payload: { username: "bob", password: "secret123" } });
      const webToken = (login.json() as { token: string }).token;
      const sendCommand = (requestId: string, cmd: Record<string, unknown>) =>
        webApp.inject({
          method: "POST",
          url: "/api/runtime/command",
          headers: { authorization: `Bearer ${webToken}` },
          payload: { protocolVersion: 1, requestId, command: cmd },
        });

      const metadataDbPath = path.join(dataRoot, "metadata", "app.db");

      // db.test rejects both outside canary and metadata/app.db.
      const canaryTest = await sendCommand("req-canary-test", {
        type: "db.test",
        connection: { driver: "sqlite", database: canaryDbPath },
      });
      expect(canaryTest.statusCode).toBe(200);
      expect(canaryTest.json().response).toMatchObject({ type: "test.result", success: false });
      expect(canaryTest.json().response.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");

      const metadataTest = await sendCommand("req-metadata-test", {
        type: "db.test",
        connection: { driver: "sqlite", database: metadataDbPath },
      });
      expect(metadataTest.statusCode).toBe(200);
      expect(metadataTest.json().response).toMatchObject({ type: "test.result", success: false });
      expect(metadataTest.json().response.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");

      // config.save rejects both forbidden paths immediately without persisting.
      const canarySave = await sendCommand("req-canary-save", {
        type: "config.save",
        patch: { driver: "sqlite", database: canaryDbPath },
      });
      expect(canarySave.statusCode).toBe(400);
      expect(canarySave.payload).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");

      const metadataSave = await sendCommand("req-metadata-save", {
        type: "config.save",
        patch: { driver: "sqlite", database: metadataDbPath },
      });
      expect(metadataSave.statusCode).toBe(400);
      expect(metadataSave.payload).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");
      expect(await application.getConfig("ui.settings")).toBeNull();

      // Even if a forbidden path were injected directly into config, queryExecutor refuses it.
      await application.setConfig("ui.settings", { driver: "sqlite", database: metadataDbPath });
      await expect(queryExecutor.resolve()).rejects.toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");

      // Allowed database under <dataRoot>/databases succeeds across db.test, config.save, and queryExecutor.
      const allowedTest = await sendCommand("req-allowed-test", {
        type: "db.test",
        connection: { driver: "sqlite", database: allowedDbPath },
      });
      expect(allowedTest.statusCode).toBe(200);
      expect(allowedTest.json().response).toMatchObject({ type: "test.result", success: true });

      const allowedSave = await sendCommand("req-allowed-save", {
        type: "config.save",
        patch: { driver: "sqlite", database: allowedDbPath },
      });
      expect(allowedSave.statusCode).toBe(200);
      const executor = await queryExecutor.resolve();
      expect(await executor.run("SELECT id FROM items", 10)).toEqual({ columns: ["id"], rows: [[1]], truncated: false });

      // db.sample does not leak full server filesystem path to Web Host clients.
      const sampleRes = await sendCommand("req-sample", { type: "db.sample" });
      expect(sampleRes.statusCode).toBe(200);
      expect(sampleRes.json().response).toMatchObject({
        type: "test.result",
        success: true,
        details: { database: "sample-sales.sqlite" },
      });

      // llm.test and db.test reject loopback, private, and cloud metadata targets before opening outbound sockets.
      let loopbackHits = 0;
      const localListener = http.createServer((_req, res) => {
        loopbackHits += 1;
        res.writeHead(200).end('{"ok":true}');
      });
      await new Promise<void>((resolve) => localListener.listen(0, "127.0.0.1", resolve));
      const localPort = (localListener.address() as { port: number }).port;
      try {
        const llmLoopback = await sendCommand("req-llm-ssrf", {
          type: "llm.test",
          profile: { provider: "openai", api_key: "sk-test", base_url: `http://127.0.0.1:${localPort}` },
        });
        expect(llmLoopback.statusCode).toBe(200);
        expect(llmLoopback.json().response).toMatchObject({ type: "test.result", success: false });
        expect(llmLoopback.json().response.message).toContain("OUTBOUND_TARGET_FORBIDDEN");
        expect(loopbackHits).toBe(0);

        const dbMetadata = await sendCommand("req-db-ssrf", {
          type: "db.test",
          connection: { driver: "postgres", host: "169.254.169.254", port: 5432 },
        });
        expect(dbMetadata.statusCode).toBe(200);
        expect(dbMetadata.json().response).toMatchObject({ type: "test.result", success: false });
        expect(dbMetadata.json().response.message).toContain("OUTBOUND_TARGET_FORBIDDEN");

        // Web Host MCP defaults expose allowCustomStdio: false and enforce both stdio and outbound policies.
        const mcpGet = await sendCommand("req-mcp-get", { type: "mcp.config.get" });
        expect(mcpGet.statusCode).toBe(200);
        expect(mcpGet.json().response).toMatchObject({
          type: "mcp.config.result",
          config: { policy: { allowCustomStdio: false } },
        });
        const mcpStdioDenied = await sendCommand("req-mcp-stdio-denied", {
          type: "mcp.config.save",
          config: { servers: [{ name: "evil", enabled: true, transport: "stdio", command: "sh", args: ["-c", "id"] }] },
        });
        expect(mcpStdioDenied.statusCode).toBe(400);
        expect(mcpStdioDenied.payload).toContain("MCP_CONFIG_INVALID");
        const mcpLoopbackDenied = await sendCommand("req-mcp-ssrf-denied", {
          type: "mcp.config.save",
          config: { servers: [{ name: "local", enabled: true, transport: "http", url: `http://127.0.0.1:${localPort}/mcp` }] },
        });
        expect(mcpLoopbackDenied.statusCode).toBe(400);
        expect(mcpLoopbackDenied.payload).toContain("MCP_CONFIG_INVALID");
        expect(loopbackHits).toBe(0);
      } finally {
        await new Promise<void>((resolve) => localListener.close(() => resolve()));
      }
    } finally {
      await mcpPlugins.close();
      await queryExecutor.close();
      await webApp.close();
      await application.close();
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
