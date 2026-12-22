import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataAgentRuntime } from "./protocol.js";
import { WorkspaceStore } from "./workspace.js";

describe("workspace commands", () => {
  it("writes and reads through DataAgentRuntime", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-command-"));
    const runtime = new DataAgentRuntime({ workspace: new WorkspaceStore(root) });
    const context = { userId: "local", host: "electron" as const };
    await runtime.dispatch({ protocolVersion: 1, requestId: "write", command: { type: "workspace.write", path: "note.txt", content: "one\ntwo\nthree" } }, context);
    const result = await runtime.dispatch({ protocolVersion: 1, requestId: "read", command: { type: "workspace.read", path: "note.txt", startLine: 2, endLine: 3 } }, context);
    expect((result.response as { content: string }).content).toBe("two\nthree");
    const whole = await runtime.dispatch({ protocolVersion: 1, requestId: "whole", command: { type: "workspace.read", path: "note.txt" } }, context);
    expect((whole.response as { content: string }).content).toBe("one\ntwo\nthree");
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "invalid", command: { type: "workspace.read", path: "note.txt", startLine: 3, endLine: 2 } }, context)).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "escape", command: { type: "workspace.read", path: "../outside.txt" } }, context)).rejects.toThrow();
    await writeFile(join(root, "large.txt"), "z".repeat(60000), "utf8");
    const capped = await runtime.dispatch({ protocolVersion: 1, requestId: "cap", command: { type: "workspace.read", path: "large.txt" } }, context);
    expect(Buffer.byteLength((capped.response as { content: string }).content, "utf8")).toBeLessThanOrEqual(50 * 1024);
    await rm(root, { recursive: true, force: true });
  });

  it("requires sessionId and scopes workspace commands on web host", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-web-command-"));
    const store = new WorkspaceStore(root);
    const runtime = new DataAgentRuntime({ workspace: store });
    await mkdir(join(root, "alice-session", ".data-agent-private"), { recursive: true });
    await mkdir(join(root, ".data-agent-private"), { recursive: true });
    await writeFile(join(root, "alice-session", "victim-report.txt"), "alice-secret", "utf8");
    await writeFile(join(root, ".data-agent-private", "audit-marker.txt"), "root-private", "utf8");
    await writeFile(join(root, "alice-session", ".data-agent-private", "session-marker.txt"), "session-private", "utf8");

    const unscopedBob = { userId: "bob", host: "web" as const };
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "list-no-session", command: { type: "workspace.list" } }, unscopedBob)).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "read-no-session", command: { type: "workspace.read", path: "alice-session/victim-report.txt" } }, unscopedBob)).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "write-no-session", command: { type: "workspace.write", path: "alice-session/tamper.txt", content: "x" } }, unscopedBob)).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "delete-no-session", command: { type: "workspace.delete", path: "alice-session/victim-report.txt" } }, unscopedBob)).rejects.toMatchObject({ code: "INVALID_CONTEXT" });

    const scopedBob = { userId: "bob", host: "web" as const, sessionId: "bob-session" };
    await runtime.dispatch({ protocolVersion: 1, requestId: "bob-write", command: { type: "workspace.write", path: "notes.txt", content: "bob-only" } }, scopedBob);
    const bobList = await runtime.dispatch({ protocolVersion: 1, requestId: "bob-list", command: { type: "workspace.list" } }, scopedBob);
    expect((bobList.response as { files: string[] }).files).toEqual(["notes.txt"]);
    expect(await readFile(join(root, "bob-session", "notes.txt"), "utf8")).toBe("bob-only");

    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "escape-read", command: { type: "workspace.read", path: "../alice-session/victim-report.txt" } }, scopedBob)).rejects.toThrow("WORKSPACE_PATH_ESCAPE");
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "escape-write", command: { type: "workspace.write", path: "../alice-session/tamper.txt", content: "x" } }, scopedBob)).rejects.toThrow("WORKSPACE_PATH_ESCAPE");
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "escape-delete", command: { type: "workspace.delete", path: "../alice-session/victim-report.txt" } }, scopedBob)).rejects.toThrow("WORKSPACE_PATH_ESCAPE");

    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "private-dot", command: { type: "workspace.read", path: "./.data-agent-private/audit-marker.txt" } }, scopedBob)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "private-sub", command: { type: "workspace.write", path: "sub/../.data-agent-private/audit-marker.txt", content: "x" } }, scopedBob)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "private-nested", command: { type: "workspace.delete", path: "nested/.data-agent-private/session-marker.txt" } }, scopedBob)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");

    await expect(runtime.dispatch({ protocolVersion: 1, requestId: "delete-root", command: { type: "workspace.delete", path: "." } }, scopedBob)).rejects.toThrow("WORKSPACE_ROOT_DELETE_FORBIDDEN");
    expect(existsSync(join(root, "bob-session"))).toBe(true);
    expect(existsSync(join(root, "bob-session", "notes.txt"))).toBe(true);

    await rm(root, { recursive: true, force: true });
  });
});
