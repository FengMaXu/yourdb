import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataAgentRuntime } from "./protocol.js";
import { WorkspaceStore } from "./workspace.js";
import { createDataAgentApplication } from "./application/data-agent-application.js";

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

  it("scopes workspace.list and workspace.delete to context.sessionId and hides private files", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-scoped-"));
    try {
      const store = new WorkspaceStore(root);
      const runtime = new DataAgentRuntime({ workspace: store });
      const ctxA = { userId: "alice", host: "web" as const, sessionId: "session-a" };
      const ctxB = { userId: "bob", host: "web" as const, sessionId: "session-b" };

      await expect(
        runtime.dispatch({ protocolVersion: 1, requestId: "no-session-list", command: { type: "workspace.list" } }, { userId: "alice", host: "web" }),
      ).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
      await expect(
        runtime.dispatch({ protocolVersion: 1, requestId: "no-session-delete", command: { type: "workspace.delete", path: "note.txt" } }, { userId: "alice", host: "web" }),
      ).rejects.toMatchObject({ code: "INVALID_CONTEXT" });

      const scopedA = await store.scoped("session-a");
      const scopedB = await store.scoped("session-b");
      await scopedA.write("reports/q4_sales_report.md", "# Q4 Report");
      await scopedA.write("orders_2026.csv", "id,amount\n1,100\n");
      await mkdir(join(scopedA.root, ".data-agent-private"), { recursive: true });
      await writeFile(join(scopedA.root, ".data-agent-private", "secret.txt"), "hidden", "utf8");
      await writeFile(join(scopedA.root, "session.audit.log"), "audit", "utf8");
      await scopedB.write("reports/bob_only.md", "# Bob");

      const listA = await runtime.dispatch({ protocolVersion: 1, requestId: "list-a", sessionId: "session-a", command: { type: "workspace.list" } }, ctxA);
      const resA = listA.response as { operation: string; files?: string[]; items?: Array<{ path: string; size: number; modifiedAt: number }> };
      expect(resA.operation).toBe("list");
      expect(resA.files?.sort()).toEqual(["orders_2026.csv", "reports/q4_sales_report.md"]);
      expect(resA.items?.map((i) => i.path).sort()).toEqual(["orders_2026.csv", "reports/q4_sales_report.md"]);
      for (const item of resA.items ?? []) {
        expect(item.size).toBeGreaterThan(0);
        expect(item.modifiedAt).toBeGreaterThan(0);
      }

      const listB = await runtime.dispatch({ protocolVersion: 1, requestId: "list-b", sessionId: "session-b", command: { type: "workspace.list" } }, ctxB);
      const resB = listB.response as { files?: string[] };
      expect(resB.files).toEqual(["reports/bob_only.md"]);

      await expect(
        runtime.dispatch({ protocolVersion: 1, requestId: "del-private", sessionId: "session-a", command: { type: "workspace.delete", path: ".data-agent-private/secret.txt" } }, ctxA),
      ).rejects.toThrow("PRIVATE_WORKSPACE_PATH");

      const delA = await runtime.dispatch({ protocolVersion: 1, requestId: "del-a", sessionId: "session-a", command: { type: "workspace.delete", path: "orders_2026.csv" } }, ctxA);
      expect((delA.response as { operation: string; path?: string })).toMatchObject({ operation: "delete", path: "orders_2026.csv" });

      const listAfter = await runtime.dispatch({ protocolVersion: 1, requestId: "list-a2", sessionId: "session-a", command: { type: "workspace.list" } }, ctxA);
      expect((listAfter.response as { files?: string[] }).files).toEqual(["reports/q4_sales_report.md"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("enforces authorizeSession on workspace.list and workspace.delete through DataAgentApplication", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "data-agent-app-workspace-"));
    const app = await createDataAgentApplication({
      dataRoot,
      host: "web",
      resolveProfile: () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "test-key" }),
    });
    try {
      const taskRes = await app.dispatch(
        { protocolVersion: 1, requestId: "t1", command: { type: "task.create", name: "Sales" } },
        { userId: "alice", host: "web" },
      );
      const taskId = (taskRes.response as { item: { id: string } }).item.id;
      const sessRes = await app.dispatch(
        { protocolVersion: 1, requestId: "s1", command: { type: "session.create", taskId, name: "Q4" } },
        { userId: "alice", host: "web" },
      );
      const sessionId = (sessRes.response as { item: { id: string } }).item.id;

      await (await app.workspace.scoped(sessionId)).write("reports/summary.md", "hello");

      const allowed = await app.dispatch(
        { protocolVersion: 1, requestId: "l1", sessionId, command: { type: "workspace.list" } },
        { userId: "alice", host: "web", sessionId },
      );
      expect((allowed.response as { files?: string[] }).files).toEqual(["reports/summary.md"]);

      await expect(
        app.dispatch(
          { protocolVersion: 1, requestId: "l2", sessionId, command: { type: "workspace.list" } },
          { userId: "bob", host: "web", sessionId },
        ),
      ).rejects.toThrow("SESSION_ACCESS_DENIED");

      await expect(
        app.dispatch(
          { protocolVersion: 1, requestId: "d1", sessionId, command: { type: "workspace.delete", path: "reports/summary.md" } },
          { userId: "bob", host: "web", sessionId },
        ),
      ).rejects.toThrow("SESSION_ACCESS_DENIED");
    } finally {
      await app.close();
      await rm(dataRoot, { recursive: true, force: true });
    }
  });
});

