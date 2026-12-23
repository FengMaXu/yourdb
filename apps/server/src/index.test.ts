import { describe, expect, it, vi } from "vitest";
import { createDataAgentApplication } from "@data-agent/runtime";
import { DataAgentRuntime, WorkspaceStore } from "@data-agent/runtime/testing";
import { createRuntimeServer } from "./index.js";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

 const trustedWebContext = { contextFactory: () => ({ userId: "web-dev", host: "web" as const }) };

 describe("Fastify Host", () => {
  it("supports Web registration and Bearer-token login", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime());
    const registered = await app.inject({ method: "POST", url: "/auth/register", payload: { username: "alice", password: "secret" } });
    expect(registered.statusCode).toBe(200);
    const loggedIn = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "alice", password: "secret" } });
    expect(loggedIn.statusCode).toBe(200);
    expect(loggedIn.json().token).toEqual(expect.any(String));
    await app.close();
  });

  it("issues a valid bearer token on POST /auth/register while hashing the password once", async () => {
    const runtime = new DataAgentRuntime();
    const hashSpy = vi.spyOn(
      runtime.authService as unknown as { hash: (password: string, salt: Buffer) => Promise<Buffer> },
      "hash",
    );
    const app = await createRuntimeServer(runtime);

    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { username: "alice", password: "secret", display_name: "Alice Admin" },
    });
    expect(registered.statusCode).toBe(200);
    const payload = registered.json() as {
      token: string;
      expires_at: number;
      user: { id: string; username: string; display_name: string };
    };
    expect(payload).toEqual({
      token: expect.any(String),
      expires_at: expect.any(Number),
      user: { id: expect.any(String), username: "alice", display_name: "Alice Admin" },
    });
    expect(payload.expires_at).toBeGreaterThan(Date.now());
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const setCookie = registered.headers["set-cookie"] as string;
    expect(setCookie).toContain(`data_agent_session=${encodeURIComponent(payload.token)}`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const maxAgeMatch = /Max-Age=(\d+)/.exec(setCookie);
    expect(maxAgeMatch).not.toBeNull();
    const expectedMaxAge = Math.max(0, Math.floor((payload.expires_at - Date.now()) / 1000));
    expect(Math.abs(Number(maxAgeMatch![1]) - expectedMaxAge)).toBeLessThanOrEqual(5);
    const cookiePair = setCookie.split(";")[0]!;

    const cookieStatus = await app.inject({
      method: "GET",
      url: "/auth/status",
      headers: { cookie: cookiePair },
    });
    expect(cookieStatus.statusCode).toBe(200);
    expect(cookieStatus.json()).toEqual({
      authenticated: true,
      user: payload.user,
      registration_open: false,
    });

    const status = await app.inject({
      method: "GET",
      url: "/auth/status",
      headers: { authorization: `Bearer ${payload.token}` },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      authenticated: true,
      user: payload.user,
      registration_open: false,
    });

    const probe = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { authorization: `Bearer ${payload.token}` },
      payload: { protocolVersion: 1, requestId: "req-auth", command: { type: "runtime.probe" } },
    });
    expect(probe.statusCode).toBe(200);
    await app.close();
  });

  it("rejects runtime commands without authentication by default", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime());
    const response = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      payload: { protocolVersion: 1, requestId: "unauthenticated", command: { type: "runtime.probe" } },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: "AUTH_REQUIRED" } });
    await app.close();
  });

  it("dispatches the same runtime probe contract as Electron", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime(), trustedWebContext);

    const response = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      payload: {
        protocolVersion: 1,
        requestId: "req-1",
        command: { type: "runtime.probe" },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      protocolVersion: 1,
      requestId: "req-1",
      response: { type: "runtime.probe.result" },
    });
    await app.close();
  });

  it("uploads a Workspace file through the dedicated multipart route", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-workspace-"));
    const app = await createRuntimeServer(new DataAgentRuntime(), { ...trustedWebContext, workspace: new WorkspaceStore(root) });
    const form = new FormData(); form.append("file", new Blob(["hello"]), "hello.txt");
    const response = await app.inject({ method: "POST", url: "/api/workspace/upload", payload: form as any, headers: { "content-type": "multipart/form-data" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ filename: "hello.txt", relative_path: "hello.txt", size: 5 });
    expect(await readFile(join(root, "hello.txt"), "utf8")).toBe("hello");
    await app.close(); await rm(root, { recursive: true, force: true });
  });

  it("stores uploads inside the requested session workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-session-upload-"));
    const app = await createRuntimeServer(new DataAgentRuntime(), { ...trustedWebContext, workspace: new WorkspaceStore(root) });
    const form = new FormData(); form.append("file", new Blob(["isolated"]), "report.txt");

    const response = await app.inject({ method: "POST", url: "/api/workspace/upload?session_id=session-A", payload: form as any, headers: { "content-type": "multipart/form-data" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ relative_path: "report.txt", session_id: "session-A" });
    expect(await readFile(join(root, "session-A", "report.txt"), "utf8")).toBe("isolated");
    await expect(readFile(join(root, "report.txt"), "utf8")).rejects.toThrow();
    await app.close(); await rm(root, { recursive: true, force: true });
  });

  it("lets a prompt reference a file uploaded to the same session", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-attachment-"));
    const workspace = new WorkspaceStore(root);
    const prompts: string[] = [];
    const runtime = new DataAgentRuntime({ workspace, agent: { prompt: async (text: string) => { prompts.push(text); return { operationId: "op" }; } } });
    const app = await createRuntimeServer(runtime, { ...trustedWebContext, workspace });
    const form = new FormData(); form.append("file", new Blob(["region,amount\nEast,1\n"]), "sales.csv");
    await app.inject({ method: "POST", url: "/api/workspace/upload?session_id=session-A", payload: form as any, headers: { "content-type": "multipart/form-data" } });

    const command = (sessionId: string) => ({ protocolVersion: 1, requestId: `prompt-${sessionId}`, sessionId, command: { type: "agent.prompt", prompt: "汇总", attachments: [{ path: "sales.csv" }] } });
    const accepted = await app.inject({ method: "POST", url: "/api/runtime/command", payload: command("session-A") });
    const elsewhere = await app.inject({ method: "POST", url: "/api/runtime/command", payload: command("session-B") });

    expect(accepted.statusCode).toBe(200);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/^汇总\n\n<attachments>\n[\s\S]*- sales\.csv \(\d+ B\)\n<\/attachments>$/);
    expect(elsewhere.statusCode).toBe(400);
    expect(prompts).toHaveLength(1);
    await app.close(); await rm(root, { recursive: true, force: true });
  });

  it("serves workspace-root images through a session URL without changing their bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-image-"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]);
    await writeFile(join(root, "chart.png"), png);
    const app = await createRuntimeServer(new DataAgentRuntime(), { ...trustedWebContext, workspace: new WorkspaceStore(root) });

    const response = await app.inject({ method: "GET", url: "/api/workspace/download?path=session-A%2Fchart.png" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.rawPayload).toEqual(png);
    await app.close(); await rm(root, { recursive: true, force: true });
  });

  it("authenticates inline workspace images via HttpOnly session cookie and rejects query access tokens", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-auth-image-"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(join(root, "chart.png"), png);
    const runtime = new DataAgentRuntime();
    const app = await createRuntimeServer(runtime, { workspace: new WorkspaceStore(root) });
    const registered = await app.inject({ method: "POST", url: "/auth/register", payload: { username: "alice", password: "secret" } });
    expect(registered.statusCode).toBe(200);
    const { token, expires_at } = registered.json() as { token: string; expires_at: number };
    expect(expires_at).toBeGreaterThan(Date.now());
    const setCookie = registered.headers["set-cookie"] as string;
    expect(setCookie).toContain("data_agent_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    const cookiePair = setCookie.split(";")[0]!;

    // Query parameter ?access_token= must be rejected on both /auth/status and /api/workspace/download.
    const statusWithQuery = await app.inject({
      method: "GET",
      url: `/auth/status?access_token=${encodeURIComponent(token)}`,
    });
    expect(statusWithQuery.statusCode).toBe(200);
    expect(statusWithQuery.json().authenticated).toBe(false);

    const downloadWithQuery = await app.inject({
      method: "GET",
      url: `/api/workspace/download?path=session-A%2Fchart.png&access_token=${encodeURIComponent(token)}`,
    });
    expect(downloadWithQuery.statusCode).toBe(401);

    // HttpOnly session cookie authenticates GET requests.
    const response = await app.inject({
      method: "GET",
      url: "/api/workspace/download?path=session-A%2Fchart.png",
      headers: { cookie: cookiePair },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-disposition"]).toBeUndefined();
    expect(response.rawPayload).toEqual(png);

    // Logout revokes the session and clears the cookie.
    const loggedOut = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: cookiePair },
    });
    expect(loggedOut.statusCode).toBe(200);
    expect(loggedOut.headers["set-cookie"]).toContain("Max-Age=0");
    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/workspace/download?path=session-A%2Fchart.png",
      headers: { cookie: cookiePair },
    });
    expect(afterLogout.statusCode).toBe(401);

    await app.close(); await rm(root, { recursive: true, force: true });
  });

  it("marks session cookie Secure over HTTPS and enforces server-side CSRF Origin/Referer checks on state-changing cookie requests", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-csrf-"));
    const runtime = new DataAgentRuntime();
    const hashSpy = vi.spyOn(
      runtime.authService as unknown as { hash: (password: string, salt: Buffer) => Promise<Buffer> },
      "hash",
    );
    const app = await createRuntimeServer(runtime, {
      corsOrigin: "https://ui.example.com/",
      workspace: new WorkspaceStore(root),
    });
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { origin: "https://ui.example.com", "x-forwarded-proto": "https" },
      payload: { username: "alice", password: "secret" },
    });
    expect(registered.statusCode).toBe(200);
    expect(hashSpy).toHaveBeenCalledTimes(1);
    const { token, expires_at } = registered.json() as { token: string; expires_at: number };
    expect(expires_at).toBeGreaterThan(Date.now());
    expect(registered.headers["access-control-allow-origin"]).toBe("https://ui.example.com");
    expect(registered.headers["access-control-allow-credentials"]).toBe("true");
    const setCookie = registered.headers["set-cookie"] as string;
    expect(setCookie).toContain("SameSite=None");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("HttpOnly");
    const cookiePair = setCookie.split(";")[0]!;

    const probePayload = { protocolVersion: 1, requestId: "csrf-probe", command: { type: "runtime.probe" } };

    // Cross-site POST with session cookie from an untrusted Origin must be rejected before execution.
    const evilOrigin = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair, origin: "https://evil.example" },
      payload: probePayload,
    });
    expect(evilOrigin.statusCode).toBe(403);
    expect(evilOrigin.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });

    // Origin: null (sandboxed iframe / data URL) must be rejected.
    const nullOrigin = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair, origin: "null" },
      payload: probePayload,
    });
    expect(nullOrigin.statusCode).toBe(403);
    expect(nullOrigin.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });

    // Missing Origin and Referer when cross-site credentials (SameSite=None) are enabled must be rejected.
    const missingOrigin = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair },
      payload: probePayload,
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingOrigin.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });

    // Untrusted Referer fallback must be rejected.
    const evilReferer = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: cookiePair, referer: "https://evil.example/logout-trap" },
    });
    expect(evilReferer.statusCode).toBe(403);
    expect(evilReferer.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });

    // Session must still be valid because the rejected CSRF logout did not execute.
    const stillAuthed = await app.inject({
      method: "GET",
      url: "/auth/status",
      headers: { cookie: cookiePair, origin: "https://evil.example" },
    });
    expect(stillAuthed.statusCode).toBe(200);
    expect(stillAuthed.json().authenticated).toBe(true);

    // Multipart upload with session cookie from an untrusted Origin must be rejected before parsing.
    const form = new FormData();
    form.append("file", new Blob(["evil"]), "evil.txt");
    const evilUpload = await app.inject({
      method: "POST",
      url: "/api/workspace/upload",
      headers: { cookie: cookiePair, origin: "https://evil.example", "content-type": "multipart/form-data" },
      payload: form as any,
    });
    expect(evilUpload.statusCode).toBe(403);
    expect(evilUpload.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });

    // Trusted Origin succeeds.
    const trustedOrigin = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair, origin: "https://ui.example.com" },
      payload: probePayload,
    });
    expect(trustedOrigin.statusCode).toBe(200);

    // Trusted Referer fallback succeeds when Origin is absent.
    const trustedReferer = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair, referer: "https://ui.example.com/app" },
      payload: probePayload,
    });
    expect(trustedReferer.statusCode).toBe(200);

    // Non-browser Bearer token auth is unaffected by cookie CSRF checks.
    const bearerReq = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { authorization: `Bearer ${token}` },
      payload: probePayload,
    });
    expect(bearerReq.statusCode).toBe(200);

    // Logout from trusted Origin succeeds.
    const trustedLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: cookiePair, origin: "https://ui.example.com" },
    });
    expect(trustedLogout.statusCode).toBe(200);

    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("rejects mismatched Origin on state-changing cookie requests even without corsOrigin", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime());
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { username: "alice", password: "secret" },
    });
    const cookiePair = (registered.headers["set-cookie"] as string).split(";")[0]!;
    const rejected = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      headers: { cookie: cookiePair, origin: "https://evil.example" },
      payload: { protocolVersion: 1, requestId: "csrf-lax", command: { type: "runtime.probe" } },
    });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.json()).toEqual({ error: { code: "CSRF_ORIGIN_DENIED" } });
    await app.close();
  });

  it("rejects concurrent /auth/register requests with AUTH_REGISTRATION_CLOSED after the first user", async () => {
    const runtime = new DataAgentRuntime();
    const app = await createRuntimeServer(runtime);
    const responses = await Promise.all(
      [1, 2, 3, 4].map((i) =>
        app.inject({
          method: "POST",
          url: "/auth/register",
          payload: { username: `user-${i}`, password: `password-${i}` },
        }),
      ),
    );
    const ok = responses.filter((r) => r.statusCode === 200);
    const closed = responses.filter((r) => r.statusCode === 400 && r.json()?.error?.code === "AUTH_REGISTRATION_CLOSED");
    expect(ok).toHaveLength(1);
    expect(closed).toHaveLength(3);
    expect(await runtime.authService.userCount()).toBe(1);
    await app.close();
  });

  it("authorizes every session-scoped command before Runtime dispatch", async () => {
    let prompts = 0;
    const runtime = new DataAgentRuntime({ agent: { prompt: async () => { prompts += 1; return { operationId: "must-not-run" }; } } });
    const app = await createRuntimeServer(runtime, { ...trustedWebContext, authorizeSession: async () => false });
    const response = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      payload: { protocolVersion: 1, requestId: "denied", sessionId: "other-users-session", command: { type: "agent.prompt", prompt: "hello" } },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: "SESSION_ACCESS_DENIED" } });
    expect(prompts).toBe(0);
    await app.close();
  });

  it("downloads an immutable publication only through its Receipt and Session", async () => {
    let reads = 0;
    const app = await createRuntimeServer(new DataAgentRuntime(), {
      ...trustedWebContext,
      authorizeSession: async (_userId, sessionId) => sessionId === "session-A",
      publicationReader: {
        readPublication: async (publicationId, context) => {
          reads += 1;
          expect(publicationId).toBe("publication-1");
          expect(context).toEqual({ userId: "web-dev", sessionId: "session-A" });
          return { summary: { format: "csv", contentHash: "sealed-hash" }, content: "value\n1\n" };
        },
      },
    });
    const denied = await app.inject({ method: "GET", url: "/api/runtime/publications/publication-1?session_id=session-B" });
    expect(denied.statusCode).toBe(403);
    const response = await app.inject({ method: "GET", url: "/api/runtime/publications/publication-1?session_id=session-A" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["content-disposition"]).toContain("publication-1.csv");
    expect(response.body).toBe("﻿value\n1\n");
    expect(reads).toBe(1);
    await app.close();
  });

  it("starts an agent prompt through the HTTP Host", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime({ agent: { prompt: async () => ({ operationId: "test-operation" }), abort: () => undefined } }), trustedWebContext);
    const response = await app.inject({ method: "POST", url: "/api/runtime/command", payload: { protocolVersion: 1, requestId: "prompt", command: { type: "agent.prompt", prompt: "hello" } } });
    expect(response.statusCode).toBe(200);
    expect(response.json().response.type).toBe("agent.prompt.accepted");
    await app.close();
  });

  it("rejects malformed commands at the HTTP boundary", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime(), trustedWebContext);

    const response = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      payload: { protocolVersion: 1, requestId: "req-1", command: { type: "unknown" } },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: "INVALID_COMMAND" } });
    await app.close();
  });

  it("rejects path traversal and unauthorized session reads on /api/workspace/download while preserving session reads and root fallback", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-traversal-"));
    const workspace = new WorkspaceStore(root);
    await workspace.write("root-only.txt", "ROOT_FILE");
    await workspace.write("session-a/owned.txt", "OWNED_FILE");
    await workspace.write("session-a/exports/report.csv", "a,b\n1,2\n");
    await workspace.write("session-b/audit-marker.txt", "CROSS_SESSION_AUDIT_MARKER_2026");
    await mkdir(join(root, ".data-agent-private"), { recursive: true });
    await mkdir(join(root, "session-a", ".data-agent-private"), { recursive: true });
    await writeFile(join(root, ".data-agent-private", "secret.txt"), "PRIVATE_MARKER", "utf8");
    await writeFile(join(root, "session-a", ".data-agent-private", "session-secret.txt"), "SESSION_PRIVATE_MARKER", "utf8");
    await writeFile(join(root, "events.audit.log"), "AUDIT_MARKER", "utf8");

    const app = await createRuntimeServer(new DataAgentRuntime(), {
      ...trustedWebContext,
      workspace,
      authorizeSession: async (_userId, sessionId) => sessionId === "session-a",
    });

    try {
      const owned = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent("session-a/owned.txt")}` });
      expect(owned.statusCode).toBe(200);
      expect(owned.body).toBe("OWNED_FILE");

      const nested = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent("session-a/exports/report.csv")}` });
      expect(nested.statusCode).toBe(200);
      expect(nested.body).toBe("a,b\n1,2\n");

      // Legacy root-directory compatibility: direct root file and authorized session fallback
      const rootFile = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent("root-only.txt")}` });
      expect(rootFile.statusCode).toBe(200);
      expect(rootFile.body).toBe("ROOT_FILE");

      const rootFallback = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent("session-a/root-only.txt")}` });
      expect(rootFallback.statusCode).toBe(200);
      expect(rootFallback.body).toBe("ROOT_FILE");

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
        const response = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodedPath}` });
        expect(response.statusCode, `expected 403 for ${encodedPath}`).toBe(403);
        expect(response.json()).toEqual({ error: { code: "WORKSPACE_ACCESS_DENIED" } });
      }
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolates workspace .html, .htm, .svg, and unrecognized downloads with security headers while keeping safe inline files", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-xss-headers-"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(join(root, "chart.png"), png);
    await writeFile(join(root, "report.html"), "<!doctype html><script>alert(1)</script>");
    await writeFile(join(root, "legacy.htm"), "<html><body>hi</body></html>");
    await writeFile(join(root, "chart.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>");
    await writeFile(join(root, "销售图表.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    await writeFile(join(root, "payload.xhtml"), "<html xmlns='http://www.w3.org/1999/xhtml'/>");
    const app = await createRuntimeServer(new DataAgentRuntime(), { ...trustedWebContext, workspace: new WorkspaceStore(root) });

    try {
      const pngRes = await app.inject({ method: "GET", url: "/api/workspace/download?path=chart.png" });
      expect(pngRes.statusCode).toBe(200);
      expect(pngRes.headers["content-type"]).toBe("image/png");
      expect(pngRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(String(pngRes.headers["content-security-policy"] ?? "")).toMatch(/\bsandbox\b/);
      expect(pngRes.headers["content-disposition"]).toBeUndefined();

      for (const [file, expectedType] of [
        ["report.html", "text/html"],
        ["legacy.htm", "text/html"],
        ["chart.svg", "image/svg+xml"],
        ["payload.xhtml", "application/octet-stream"],
      ] as const) {
        const response = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent(file)}` });
        expect(response.statusCode).toBe(200);
        expect(String(response.headers["content-type"] ?? "")).toContain(expectedType);
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(String(response.headers["content-disposition"] ?? "")).toBe(`attachment; filename="${file}"`);
        expect(String(response.headers["content-security-policy"] ?? "")).toMatch(/\bsandbox\b/);
        expect(String(response.headers["content-security-policy"] ?? "")).toContain("default-src 'none'");
      }

      const unicodeRes = await app.inject({ method: "GET", url: `/api/workspace/download?path=${encodeURIComponent("销售图表.svg")}` });
      expect(unicodeRes.statusCode).toBe(200);
      expect(unicodeRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(String(unicodeRes.headers["content-disposition"] ?? "")).toContain('attachment; filename="download.svg"');
      expect(String(unicodeRes.headers["content-disposition"] ?? "")).toContain("filename*=UTF-8''");
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("sanitizes quotes/semicolons in Content-Disposition and rejects CR/LF control characters in download paths", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime(), {
      ...trustedWebContext,
      workspace: {
        assertAccess: () => undefined,
        readBytesWithRootFallback: async () => new TextEncoder().encode("<html></html>"),
        scoped: async function () { return this; },
        upload: async () => ({ size: 0 }),
      },
    });

    try {
      const sanitized = await app.inject({
        method: "GET",
        url: `/api/workspace/download?path=${encodeURIComponent('bad"name;test.html')}`,
      });
      expect(sanitized.statusCode).toBe(200);
      expect(String(sanitized.headers["content-disposition"] ?? "")).toMatch(/^attachment; filename="[^"\r\n;]+"$/);

      const crlf = await app.inject({
        method: "GET",
        url: `/api/workspace/download?path=${encodeURIComponent('bad"\r\nX-Injected: 1;.html')}`,
      });
      expect(crlf.statusCode).toBe(403);
      expect(crlf.headers["x-injected"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("isolates workspace commands by authorized session and blocks private paths and download traversal on Web Host", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "data-agent-web-isolation-"));
    const application = await createDataAgentApplication({
      dataRoot,
      host: "web",
      resolveProfile: () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "test-key" }),
    });
    const app = await createRuntimeServer(application, {
      contextFactory: (request) => {
        const auth = request.headers.authorization;
        if (auth === "Bearer alice-token") return { userId: "alice", host: "web" as const };
        if (auth === "Bearer bob-token") return { userId: "bob", host: "web" as const };
        throw new Error("AUTH_REQUIRED");
      },
      workspace: application.workspace,
      authorizeSession: async (userId, sessionId) => (await application.authorizeSession(userId, sessionId)) === "owned",
    });

    try {
      const aliceToken = "alice-token";
      const bobToken = "bob-token";

      const sendCommand = (token: string, command: Record<string, unknown>, sessionId?: string) =>
        app.inject({
          method: "POST",
          url: "/api/runtime/command",
          headers: { authorization: `Bearer ${token}` },
          payload: {
            protocolVersion: 1,
            requestId: `req-${Date.now()}-${Math.random()}`,
            ...(sessionId ? { sessionId } : {}),
            command,
          },
        });

      const aliceTask = await sendCommand(aliceToken, { type: "task.create", name: "Alice Task" });
      const aliceTaskId = aliceTask.json().response.item.id as string;
      const aliceSession = await sendCommand(aliceToken, { type: "session.create", taskId: aliceTaskId, name: "Alice Session" });
      const aliceSessionId = aliceSession.json().response.item.id as string;

      const bobTask = await sendCommand(bobToken, { type: "task.create", name: "Bob Task" });
      const bobTaskId = bobTask.json().response.item.id as string;
      const bobSession = await sendCommand(bobToken, { type: "session.create", taskId: bobTaskId, name: "Bob Session" });
      const bobSessionId = bobSession.json().response.item.id as string;

      const form = new FormData();
      form.append("file", new Blob(["ALICE_CONFIDENTIAL"]), "victim-report.txt");
      const upload = await app.inject({
        method: "POST",
        url: `/api/workspace/upload?session_id=${encodeURIComponent(aliceSessionId)}`,
        headers: { authorization: `Bearer ${aliceToken}`, "content-type": "multipart/form-data" },
        payload: form as any,
      });
      expect(upload.statusCode).toBe(200);

      await mkdir(join(dataRoot, "workspace", ".data-agent-private"), { recursive: true });
      await mkdir(join(dataRoot, "workspace", aliceSessionId, ".data-agent-private"), { recursive: true });
      await mkdir(join(dataRoot, "workspace", bobSessionId, ".data-agent-private"), { recursive: true });
      await writeFile(join(dataRoot, "workspace", ".data-agent-private", "audit-marker.txt"), "ROOT_PRIVATE_SECRET", "utf8");
      await writeFile(join(dataRoot, "workspace", aliceSessionId, ".data-agent-private", "session-marker.txt"), "ALICE_PRIVATE_SECRET", "utf8");
      await writeFile(join(dataRoot, "workspace", bobSessionId, ".data-agent-private", "session-marker.txt"), "BOB_PRIVATE_SECRET", "utf8");

      // 1-6: All six unscoped cross-user and private-path bypasses must fail closed
      const unscopedList = await sendCommand(bobToken, { type: "workspace.list" });
      expect(unscopedList.statusCode).toBe(400);
      expect(unscopedList.json()).toMatchObject({ error: { code: "INVALID_CONTEXT" } });
      expect(unscopedList.body).not.toContain("victim-report.txt");

      const unscopedRead = await sendCommand(bobToken, { type: "workspace.read", path: `${aliceSessionId}/victim-report.txt` });
      expect(unscopedRead.statusCode).toBe(400);
      expect(unscopedRead.body).not.toContain("ALICE_CONFIDENTIAL");

      const unscopedWrite = await sendCommand(bobToken, { type: "workspace.write", path: `${aliceSessionId}/tampered-by-bob.txt`, content: "BOB_TAMPER_MARKER" });
      expect(unscopedWrite.statusCode).toBe(400);
      expect(existsSync(join(dataRoot, "workspace", aliceSessionId, "tampered-by-bob.txt"))).toBe(false);

      const unscopedDelete = await sendCommand(bobToken, { type: "workspace.delete", path: `${aliceSessionId}/victim-report.txt` });
      expect(unscopedDelete.statusCode).toBe(400);
      expect(await readFile(join(dataRoot, "workspace", aliceSessionId, "victim-report.txt"), "utf8")).toBe("ALICE_CONFIDENTIAL");

      const unscopedPrivateRoot = await sendCommand(bobToken, { type: "workspace.read", path: "./.data-agent-private/audit-marker.txt" });
      expect(unscopedPrivateRoot.statusCode).toBe(400);
      expect(unscopedPrivateRoot.body).not.toContain("ROOT_PRIVATE_SECRET");

      const unscopedPrivateSession = await sendCommand(bobToken, { type: "workspace.read", path: `${aliceSessionId}/.data-agent-private/session-marker.txt` });
      expect(unscopedPrivateSession.statusCode).toBe(400);
      expect(unscopedPrivateSession.body).not.toContain("ALICE_PRIVATE_SECRET");

      // Cross-session command with Alice's sessionId must fail with 403 SESSION_ACCESS_DENIED
      const crossSession = await sendCommand(bobToken, { type: "workspace.list" }, aliceSessionId);
      expect(crossSession.statusCode).toBe(403);
      expect(crossSession.json()).toMatchObject({ error: { code: "SESSION_ACCESS_DENIED" } });

      // Bob's own session: authorized operations work, traversal & private paths & root/dir delete fail closed
      const bobWrite = await sendCommand(bobToken, { type: "workspace.write", path: "bob.txt", content: "BOB_OK" }, bobSessionId);
      expect(bobWrite.statusCode).toBe(200);
      const bobList = await sendCommand(bobToken, { type: "workspace.list" }, bobSessionId);
      expect(bobList.statusCode).toBe(200);
      expect(bobList.json().response).toMatchObject({
        operation: "list",
        files: ["bob.txt"],
        items: [expect.objectContaining({ path: "bob.txt", size: 6 })],
      });

      const bobEscapeRead = await sendCommand(bobToken, { type: "workspace.read", path: `../${aliceSessionId}/victim-report.txt` }, bobSessionId);
      expect(bobEscapeRead.statusCode).toBeGreaterThanOrEqual(400);
      expect(bobEscapeRead.body).not.toContain("ALICE_CONFIDENTIAL");

      const bobPrivateRead = await sendCommand(bobToken, { type: "workspace.read", path: "./.data-agent-private/session-marker.txt" }, bobSessionId);
      expect(bobPrivateRead.statusCode).toBeGreaterThanOrEqual(400);
      expect(bobPrivateRead.body).not.toContain("BOB_PRIVATE_SECRET");

      const bobRootDelete = await sendCommand(bobToken, { type: "workspace.delete", path: "." }, bobSessionId);
      expect(bobRootDelete.statusCode).toBeGreaterThanOrEqual(400);
      expect(existsSync(join(dataRoot, "workspace", bobSessionId, "bob.txt"))).toBe(true);

      const bobFileDelete = await sendCommand(bobToken, { type: "workspace.delete", path: "bob.txt" }, bobSessionId);
      expect(bobFileDelete.statusCode).toBe(200);
      expect(bobFileDelete.json().response).toMatchObject({ operation: "delete", path: "bob.txt" });
      expect(existsSync(join(dataRoot, "workspace", bobSessionId, "bob.txt"))).toBe(false);

      // Download route must normalize <ownSession>/../<victimSession>/file before checking session ownership
      const traversalDownload = await app.inject({
        method: "GET",
        url: `/api/workspace/download?path=${encodeURIComponent(`${bobSessionId}/../${aliceSessionId}/victim-report.txt`)}`,
        headers: { authorization: `Bearer ${bobToken}` },
      });
      expect(traversalDownload.statusCode).toBe(403);
      expect(traversalDownload.body).not.toContain("ALICE_CONFIDENTIAL");

      const authorizedDownload = await app.inject({
        method: "GET",
        url: `/api/workspace/download?path=${encodeURIComponent(`${aliceSessionId}/victim-report.txt`)}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(authorizedDownload.statusCode).toBe(200);
      expect(authorizedDownload.body).toBe("ALICE_CONFIDENTIAL");
    } finally {
      await app.close();
      await application.close();
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("maps typed runtime errors to matching HTTP status codes and sanitized envelopes", async () => {
    const { DataAgentRuntimeError } = await import("@data-agent/runtime/testing");
    const cases = [
      { error: new DataAgentRuntimeError("SESSION_ACCESS_DENIED", "Session belongs to another user"), status: 403, code: "SESSION_ACCESS_DENIED", retryable: false },
      { error: new DataAgentRuntimeError("SESSION_BUSY", "Session is already running an operation"), status: 409, code: "SESSION_BUSY", retryable: true },
      { error: new DataAgentRuntimeError("CLARIFICATION_SETTLED", "Unknown or already settled clarification"), status: 409, code: "CLARIFICATION_SETTLED", retryable: false },
      { error: new DataAgentRuntimeError("LLM_NOT_CONFIGURED", "LLM_NOT_CONFIGURED: add a model API key"), status: 422, code: "LLM_NOT_CONFIGURED", retryable: false },
      { error: new DataAgentRuntimeError("INVALID_CONTEXT", "Invalid request context"), status: 400, code: "INVALID_CONTEXT", retryable: false },
    ];

    for (const item of cases) {
      const runtime = new DataAgentRuntime({
        agent: {
          prompt: async () => { throw item.error; },
        },
      });
      const app = await createRuntimeServer(runtime, trustedWebContext);
      const response = await app.inject({
        method: "POST",
        url: "/api/runtime/command",
        payload: { protocolVersion: 1, requestId: `req-${item.code}`, command: { type: "agent.prompt", prompt: "hello" } },
      });
      expect(response.statusCode).toBe(item.status);
      expect(response.json()).toEqual({
        error: {
          code: item.code,
          message: item.error.message,
          retryable: item.retryable,
        },
      });
      await app.close();
    }
  });

  it("returns HTTP 500 with a sanitized message for unexpected internal faults", async () => {
    const runtime = new DataAgentRuntime({
      agent: {
        prompt: async () => { throw new Error("SQLITE_CANTOPEN: /home/secret/private.db\n    at secretFn (/app/secret.ts:10:2)"); },
      },
    });
    const app = await createRuntimeServer(runtime, trustedWebContext);
    const response = await app.inject({
      method: "POST",
      url: "/api/runtime/command",
      payload: { protocolVersion: 1, requestId: "req-500", command: { type: "agent.prompt", prompt: "hello" } },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
        retryable: true,
      },
    });
    expect(response.body).not.toContain("/home/secret");
    expect(response.body).not.toContain("secretFn");
    await app.close();
  });

  it("returns structured error envelopes on /api/workspace/upload failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-upload-err-"));
    const app = await createRuntimeServer(new DataAgentRuntime(), {
      ...trustedWebContext,
      workspace: new WorkspaceStore(root),
      authorizeSession: async () => false,
    });
    const form = new FormData();
    form.append("file", new Blob(["hello"]), "hello.txt");
    const denied = await app.inject({
      method: "POST",
      url: "/api/workspace/upload?session_id=session-denied",
      payload: form as any,
      headers: { "content-type": "multipart/form-data" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({
      error: {
        code: "SESSION_ACCESS_DENIED",
        message: expect.any(String),
        retryable: false,
      },
    });

    const missing = await app.inject({
      method: "POST",
      url: "/api/workspace/upload",
      payload: {},
      headers: { "content-type": "application/json" },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({
      error: {
        code: "WORKSPACE_UPLOAD_FAILED",
        message: expect.any(String),
        retryable: true,
      },
    });
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("sets Cross-Origin-Opener-Policy and X-Frame-Options isolation headers on responses", async () => {
    const app = await createRuntimeServer(new DataAgentRuntime(), trustedWebContext);
    const response = await app.inject({ method: "GET", url: "/auth/status" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    await app.close();
  });

  it("rejects external Python executable overrides and unisolated python.run over POST /api/runtime/command", async () => {
    const { MetadataStore } = await import("@data-agent/runtime/testing");
    const root = await mkdtemp(join(tmpdir(), "data-agent-server-python-sec-"));
    const metadata = new MetadataStore(join(root, "app.db"));
    const workspace = new WorkspaceStore(join(root, "workspace"));
    const runtime = new DataAgentRuntime({
      metadata,
      workspace,
      pythonExecutable: process.execPath,
      bundledPythonExecutable: process.execPath,
    });
    const app = await createRuntimeServer(runtime, { ...trustedWebContext, workspace });
    try {
      const testExt = await app.inject({
        method: "POST",
        url: "/api/runtime/command",
        payload: {
          protocolVersion: 1,
          requestId: "py-test-ext",
          command: { type: "python.runtime.test", mode: "external", executable: process.execPath },
        },
      });
      expect(testExt.statusCode).toBe(400);
      expect(testExt.json()).toMatchObject({ error: { code: "INVALID_COMMAND" } });

      const saveExt = await app.inject({
        method: "POST",
        url: "/api/runtime/command",
        payload: {
          protocolVersion: 1,
          requestId: "py-save-ext",
          command: { type: "config.save", patch: { python_runtime: { mode: "external", executable: process.execPath } } },
        },
      });
      expect(saveExt.statusCode).toBe(400);
      expect(saveExt.json()).toMatchObject({ error: { code: "INVALID_COMMAND" } });
      expect(await metadata.getConfig("ui.settings")).toBeNull();

      const runUnisolated = await app.inject({
        method: "POST",
        url: "/api/runtime/command",
        payload: {
          protocolVersion: 1,
          requestId: "py-run-web",
          sessionId: "session-web-1",
          command: { type: "python.run", code: "print('hi')" },
        },
      });
      expect(runUnisolated.statusCode).toBe(400);
      expect(runUnisolated.json()).toMatchObject({ error: { code: "INVALID_COMMAND" } });
    } finally {
      await app.close();
      await metadata.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
