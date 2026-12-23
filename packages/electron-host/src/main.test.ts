import { describe, expect, it, vi } from "vitest";
import http from "node:http";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { MetadataStore, WorkspaceStore } from "@data-agent/runtime/testing";
import { registerApplicationProtocol, registerDesktopCapabilities, resolveRuntimePaths, startElectronHost, testLlmProfile, usePackagedDataFolder } from "./main.js";

describe("usePackagedDataFolder", () => {
  const app = (isPackaged: boolean) => {
    const setPath = vi.fn();
    return { setPath, app: { isPackaged, setPath, getPath: () => path.join("C:", "Users", "u", "AppData", "Roaming"), whenReady: async () => {}, quit: () => {} } };
  };

  it("keeps the installed app's data in <appData>/yourdb, where 0.1.0 kept it", () => {
    const { app: installed, setPath } = app(true);
    usePackagedDataFolder(installed);
    expect(setPath).toHaveBeenCalledWith("userData", path.join("C:", "Users", "u", "AppData", "Roaming", "yourdb"));
  });

  it("leaves a run from the repository on Electron's default folder", () => {
    const { app: dev, setPath } = app(false);
    usePackagedDataFolder(dev);
    expect(setPath).not.toHaveBeenCalled();
  });
});

describe("resolveRuntimePaths", () => {
  it("resolves the renderer dist relative to the frontend root in dev layout", () => {
    // Dev: frontend/electron-host/main.cjs -> app root is two levels up.
    const fakeDir = path.join("D:", "data_agent", "frontend", "electron-host");
    const paths = resolveRuntimePaths({ userDataDir: "C:\\u", appDir: path.resolve(fakeDir, "..") });
    expect(paths.rendererDist).toBe(path.join("D:", "data_agent", "frontend", "dist"));
    expect(paths.userDataDir).toBe("C:\\u");
  });

  it("resolves the renderer dist inside app.asar when packaged", () => {
    // Packaged: resources/app.asar/electron-host -> app root is one level up.
    const fakeDir = path.join("C:", "app", "resources", "app.asar", "electron-host");
    const paths = resolveRuntimePaths({ userDataDir: "C:\\u", appDir: path.resolve(fakeDir, "..") });
    expect(paths.rendererDist).toBe(path.join("C:", "app", "resources", "app.asar", "dist"));
  });

  it("serves publications only through a Receipt-aware application callback", async () => {
    let handler: ((request: { url: string }) => Promise<Response>) | undefined;
    await registerApplicationProtocol({
      handle: async (_scheme, next) => { handler = next; },
      unhandle: () => undefined,
    }, {
      writeBytes: async () => undefined,
      readBytesWithRootFallback: async () => new Uint8Array(),
    }, async (_userId, sessionId) => sessionId === "session-1", async (publicationId, context) => {
      expect(publicationId).toBe("publication-1");
      expect(context).toEqual({ userId: "local", sessionId: "session-1" });
      return { summary: { format: "csv" }, content: "value\n1\n" };
    });
    const denied = await handler?.({ url: "data-agent://publication/runtime/publications/guess?session_id=session-2" });
    expect(denied?.status).toBe(404);
    const published = await handler?.({ url: "data-agent://publication/runtime/publications/publication-1?session_id=session-1" });
    expect(published?.headers.get("content-type")).toContain("text/csv");
    expect(await published?.text()).toBe("value\n1\n");
  });

  it("isolates workspace .html, .htm, and .svg protocol responses with security headers", async () => {
    let handler: ((request: { url: string }) => Promise<Response>) | undefined;
    await registerApplicationProtocol({
      handle: async (_scheme, next) => { handler = next; },
      unhandle: () => undefined,
    }, {
      writeBytes: async () => undefined,
      readBytesWithRootFallback: async (relativePath) => new TextEncoder().encode(`body:${relativePath}`),
    });

    for (const [file, expectedType] of [
      ["dashboards/report.html", "text/html"],
      ["legacy.htm", "text/html"],
      ["charts/sales.svg", "image/svg+xml"],
    ] as const) {
      const response = await handler?.({ url: `data-agent://workspace/workspace/files/preview?path=${encodeURIComponent(file)}` });
      expect(response?.status).toBe(200);
      expect(response?.headers.get("content-type")).toContain(expectedType);
      expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response?.headers.get("content-security-policy")).toMatch(/\bsandbox\b/);
      expect(response?.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response?.headers.get("content-disposition")).toContain("attachment; filename=");
    }

    const pngResponse = await handler?.({ url: "data-agent://workspace/workspace/files/preview?path=charts%2Fplot.png" });
    expect(pngResponse?.status).toBe(200);
    expect(pngResponse?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pngResponse?.headers.get("content-security-policy")).toMatch(/\bsandbox\b/);
    expect(pngResponse?.headers.get("content-disposition")).toBeNull();
  });

  it("starts the desktop Application with a workspace and host testers", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "electron-start-"));
    const metadata = new MetadataStore(path.join(root, "metadata", "app.db"));
    await metadata.setConfig("ui.settings", { provider: "openai", model: "test-model", api_key: "test-key" });
    await metadata.close();
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const eventListeners = new Map<string, (event: unknown, payload?: unknown) => void>();
    const ipcMain = {
      handle: (channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>) => { handlers.set(channel, listener); },
      removeHandler: (channel: string) => { handlers.delete(channel); },
      on: (channel: string, listener: (event: unknown, payload?: unknown) => void) => { eventListeners.set(channel, listener); },
      removeListener: (channel: string) => { eventListeners.delete(channel); },
    };
    let quitCalled = false;
    const loadedFiles: string[] = [];
    let rendererSmokeScript = "";
    let protocolHandler: ((request: { url: string }) => Promise<Response>) | undefined;
    const protocol = {
      registerSchemesAsPrivileged: vi.fn(),
      handle: vi.fn(async (_scheme: string, handler: (request: { url: string }) => Promise<Response>) => { protocolHandler = handler; }),
      unhandle: vi.fn(),
    };
    const previousSmoke = process.env.DATA_AGENT_SMOKE;
    process.env.DATA_AGENT_SMOKE = "1";
    try {
      const host = await startElectronHost({
        app: { whenReady: async () => undefined, getPath: () => root, quit: () => { quitCalled = true; } },
        BrowserWindow: class {
          webContents = { executeJavaScript: async (script: string) => {
            rendererSmokeScript = script;
            return { probe: "runtime.probe.result", config: "config.get.result", artifact: "smoke-renderer.txt", chat: "agent.prompt.accepted" };
          } };
          async loadFile(file: string) { loadedFiles.push(file); }
          async loadURL() { /* smoke mode */ }
        },
        ipcMain,
        protocol,
      });
      expect(quitCalled).toBe(false);
      expect(loadedFiles).toHaveLength(1);
      expect(loadedFiles[0]).toMatch(/[\\/]dist[\\/]index\.html$/);
      expect(rendererSmokeScript).toContain("SMOKE_CHAT_TIMEOUT");
      expect(await readFile(path.join(root, "smoke.ok"), "utf8")).toBe("renderer-runtime-config-upload-chat");
      const command = handlers.get("data-agent:command");
      const context = { protocolVersion: 1, requestId: "desktop-test", command: { type: "llm.test", profile: {} } };
      const tested = await command?.({}, context) as { response?: { type?: string; success?: boolean } };
      expect(tested.response).toMatchObject({ type: "test.result", success: false });
      const mcpConfig = await command?.({}, { protocolVersion: 1, requestId: "desktop-mcp-get", command: { type: "mcp.config.get" } }) as {
        response?: { type?: string; config?: { policy?: { allowCustomStdio?: boolean } } };
      };
      expect(mcpConfig.response).toMatchObject({
        type: "mcp.config.result",
        config: { policy: { allowCustomStdio: true } },
      });
      const sqliteDenied = await command?.({}, {
        protocolVersion: 1,
        requestId: "desktop-sqlite-denied",
        command: { type: "db.test", connection: { driver: "sqlite", database: path.join(root, "metadata", "app.db") } },
      }) as { response?: { type?: string; success?: boolean; message?: string } };
      expect(sqliteDenied.response).toMatchObject({ type: "test.result", success: false });
      expect(sqliteDenied.response?.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");
      const metadataDenied = await command?.({}, {
        protocolVersion: 1,
        requestId: "desktop-outbound-denied",
        command: { type: "db.test", connection: { driver: "postgres", host: "169.254.169.254", port: 5432 } },
      }) as { response?: { type?: string; success?: boolean; message?: string } };
      expect(metadataDenied.response).toMatchObject({ type: "test.result", success: false });
      expect(metadataDenied.response?.message).toContain("OUTBOUND_TARGET_FORBIDDEN");
      await command?.({}, { protocolVersion: 1, requestId: "workspace-test", command: { type: "workspace.write", path: "upload.txt", content: "desktop" } });
      expect(await readFile(path.join(root, "workspace", "upload.txt"), "utf8")).toBe("desktop");
      const protocolResponse = await protocolHandler?.({ url: "data-agent://workspace/workspace/files/preview?path=upload.txt" });
      expect(await protocolResponse?.text()).toBe("desktop");
      expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledOnce();
      expect((host.runtime as { dispatch?: unknown })).toBeTruthy();
      await host.dispose();
      expect(handlers.size).toBe(0);
    } finally {
      if (previousSmoke === undefined) delete process.env.DATA_AGENT_SMOKE;
      else process.env.DATA_AGENT_SMOKE = previousSmoke;
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);

  it("loads the Vite URL when Electron is started in development mode", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "electron-dev-"));
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const eventListeners = new Map<string, (event: unknown, payload?: unknown) => void>();
    const ipcMain = {
      handle: (channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>) => { handlers.set(channel, listener); },
      removeHandler: (channel: string) => { handlers.delete(channel); },
      on: (channel: string, listener: (event: unknown, payload?: unknown) => void) => { eventListeners.set(channel, listener); },
      removeListener: (channel: string) => { eventListeners.delete(channel); },
    };
    const loaded: string[] = [];
    const previousDev = process.env.DATA_AGENT_DEV;
    const previousUrl = process.env.DATA_AGENT_DEV_URL;
    process.env.DATA_AGENT_DEV = "1";
    process.env.DATA_AGENT_DEV_URL = "http://127.0.0.1:5199";
    try {
      const host = await startElectronHost({
        app: { whenReady: async () => undefined, getPath: () => root, quit: () => undefined },
        BrowserWindow: class {
          async loadFile(file: string) { loaded.push(`file:${file}`); }
          async loadURL(url: string) { loaded.push(`url:${url}`); }
        },
        ipcMain,
      });
      expect(loaded).toEqual(["url:http://127.0.0.1:5199"]);
      await host.dispose();
    } finally {
      if (previousDev === undefined) delete process.env.DATA_AGENT_DEV;
      else process.env.DATA_AGENT_DEV = previousDev;
      if (previousUrl === undefined) delete process.env.DATA_AGENT_DEV_URL;
      else process.env.DATA_AGENT_DEV_URL = previousUrl;
      await rm(root, { recursive: true, force: true });
    }
  });

  it("registers secure secret, Python picker, update, menu, and binary upload handlers", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "electron-capabilities-"));
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const ipcMain = {
      handle: (channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>) => { handlers.set(channel, listener); },
      removeHandler: (channel: string) => { handlers.delete(channel); },
    };
    const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
      decryptString: (value: Buffer) => value.toString().replace(/^encrypted:/, ""),
    };
    const workspace = { writeBytes: vi.fn(async () => undefined) };
    const updater = {
      checkForUpdates: vi.fn(async () => ({ checking: true })),
      downloadUpdate: vi.fn(async () => ({ downloaded: true })),
      quitAndInstall: vi.fn(),
    };
    const unregister = registerDesktopCapabilities(ipcMain, {
      userDataDir: root,
      safeStorage,
      dialog: { showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ["C:\\\\Python\\\\python.exe"] })) },
      autoUpdater: updater,
      workspace,
    });

    await handlers.get("data-agent:save-secrets")?.({}, { openai_api_key: "secret", default_model: "gpt-test" });
    expect(await readFile(path.join(root, "secrets.json"), "utf8")).not.toContain("secret");
    expect(await handlers.get("data-agent:get-stored-secrets")?.({}, undefined)).toEqual({ openai_api_key: "secret", default_model: "gpt-test" });
    expect(await handlers.get("data-agent:select-python-executable")?.({}, undefined)).toContain("python.exe");
    expect(await handlers.get("data-agent:check-for-updates")?.({}, undefined)).toEqual({ checking: true });
    expect(await handlers.get("data-agent:download-update")?.({}, undefined)).toEqual({ downloaded: true });
    expect(await handlers.get("data-agent:quit-and-install-update")?.({}, undefined)).toEqual({ ok: true });
    expect(await handlers.get("data-agent:workspace-upload")?.({}, { fileName: "..\\\\report.csv", bytes: Uint8Array.from([1, 2, 3]), sessionId: "s1" })).toMatchObject({ relative_path: "report.csv", size: 3, session_id: "s1" });
    expect(workspace.writeBytes).toHaveBeenCalledWith("s1/report.csv", expect.any(Uint8Array));
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();

    unregister();
    expect(handlers.size).toBe(0);
    await rm(root, { recursive: true, force: true });
  });

  it("rejects path traversal and unauthorized session reads on data-agent://workspace/workspace/files/ while preserving session reads and root fallback", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "electron-protocol-traversal-"));
    const workspace = new WorkspaceStore(root);
    await workspace.write("root-only.txt", "ROOT_FILE");
    await workspace.write("session-a/owned.txt", "OWNED_FILE");
    await workspace.write("session-a/exports/report.csv", "a,b\n1,2\n");
    await workspace.write("session-b/audit-marker.txt", "CROSS_SESSION_AUDIT_MARKER_2026");
    await mkdir(path.join(root, ".data-agent-private"), { recursive: true });
    await mkdir(path.join(root, "session-a", ".data-agent-private"), { recursive: true });
    await writeFile(path.join(root, ".data-agent-private", "secret.txt"), "PRIVATE_MARKER", "utf8");
    await writeFile(path.join(root, "session-a", ".data-agent-private", "session-secret.txt"), "SESSION_PRIVATE_MARKER", "utf8");
    await writeFile(path.join(root, "events.audit.log"), "AUDIT_MARKER", "utf8");

    let handler: ((request: { url: string }) => Promise<Response>) | undefined;
    await registerApplicationProtocol(
      {
        handle: async (_scheme, next) => { handler = next; },
        unhandle: () => undefined,
      },
      workspace,
      async (_userId, sessionId) => sessionId === "session-a",
    );

    try {
      const owned = await handler?.({ url: `data-agent://workspace/workspace/files/?path=${encodeURIComponent("session-a/owned.txt")}` });
      expect(owned?.status).toBe(200);
      expect(await owned?.text()).toBe("OWNED_FILE");

      const nested = await handler?.({ url: `data-agent://workspace/workspace/files/?path=${encodeURIComponent("session-a/exports/report.csv")}` });
      expect(nested?.status).toBe(200);
      expect(await nested?.text()).toBe("a,b\n1,2\n");

      // Legacy root-directory compatibility: direct root file and authorized session fallback
      const rootFile = await handler?.({ url: `data-agent://workspace/workspace/files/?path=${encodeURIComponent("root-only.txt")}` });
      expect(rootFile?.status).toBe(200);
      expect(await rootFile?.text()).toBe("ROOT_FILE");

      const rootFallback = await handler?.({ url: `data-agent://workspace/workspace/files/?path=${encodeURIComponent("session-a/root-only.txt")}` });
      expect(rootFallback?.status).toBe(200);
      expect(await rootFallback?.text()).toBe("ROOT_FILE");

      const rejectedQueries = [
        encodeURIComponent("session-b/audit-marker.txt"),
        encodeURIComponent("session-a/../session-b/audit-marker.txt"),
        encodeURIComponent("session-a\\..\\session-b\\audit-marker.txt"),
        "session-a/%2e%2e/session-b/audit-marker.txt",
        encodeURIComponent("/session-b/audit-marker.txt"),
        encodeURIComponent("\\session-b\\audit-marker.txt"),
        encodeURIComponent("session-a/./owned.txt"),
        encodeURIComponent("session-a/owned.txt\0"),
        encodeURIComponent(".data-agent-private/secret.txt"),
        encodeURIComponent("session-a/../.data-agent-private/secret.txt"),
        encodeURIComponent("session-a/.data-agent-private/session-secret.txt"),
        encodeURIComponent("events.audit.log"),
        encodeURIComponent("session-a/events.audit.log"),
        encodeURIComponent("session-b/root-only.txt"),
      ];

      for (const encodedPath of rejectedQueries) {
        const response = await handler?.({ url: `data-agent://workspace/workspace/files/?path=${encodedPath}` });
        expect(response?.status, `expected 404 for ${encodedPath}`).toBe(404);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Electron desktop testLlmProfile outbound validation", () => {
  it("allows loopback in local desktop mode while blocking metadata, private IPs, redirects, and raw response body leaks", async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/redirect")) {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
        return;
      }
      if (req.url?.startsWith("/fail")) {
        res.writeHead(401, { "content-type": "text/plain" }).end("UPSTREAM_SECRET_DETAIL");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      // Desktop mode allows loopback (e.g. local Ollama).
      const ok = await testLlmProfile({ provider: "openai", api_key: "local-key", base_url: baseUrl });
      expect(ok.success).toBe(true);

      // Desktop mode still blocks redirects.
      const redirected = await testLlmProfile({ provider: "openai", api_key: "local-key", base_url: `${baseUrl}/redirect` });
      expect(redirected.success).toBe(false);
      expect(redirected.message).toContain("OUTBOUND_TARGET_FORBIDDEN");

      // Desktop mode omits raw upstream response body on failure.
      const failed = await testLlmProfile({ provider: "openai", api_key: "local-key", base_url: `${baseUrl}/fail` });
      expect(failed.success).toBe(false);
      expect(failed.details).toBeUndefined();
      expect(JSON.stringify(failed)).not.toContain("UPSTREAM_SECRET_DETAIL");

      // Desktop mode still blocks cloud metadata, RFC1918 private IPs, and non-http schemes.
      for (const blocked of ["http://169.254.169.254", "http://[fd00:ec2::254]", "http://10.0.0.1", "file:///etc/passwd"]) {
        const result = await testLlmProfile({ provider: "anthropic", api_key: "sk-test", base_url: blocked });
        expect(result.success, blocked).toBe(false);
        expect(result.message, blocked).toContain("OUTBOUND_TARGET_FORBIDDEN");
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
