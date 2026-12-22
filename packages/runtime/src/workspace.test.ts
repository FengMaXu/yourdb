import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeWorkspacePath, WorkspaceStore } from "./workspace.js";

describe("WorkspaceStore", () => {
  it("rejects paths outside the workspace root", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const store = new WorkspaceStore(root);
    await expect(store.read("../outside.txt")).rejects.toThrow("WORKSPACE_PATH_ESCAPE");
    await expect(store.writeStream("../outside.txt", async (write) => write("must not escape"))).rejects.toThrow("WORKSPACE_PATH_ESCAPE");
    await rm(root, { recursive: true, force: true });
  });

  it("writes binary content atomically", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const store = new WorkspaceStore(root);
    await store.writeBytes("uploads/report.bin", Uint8Array.from([0, 1, 127, 255]));
    expect([...await readFile(join(root, "uploads", "report.bin"))]).toEqual([0, 1, 127, 255]);
    await rm(root, { recursive: true, force: true });
  });

  it("limits the root fallback to a missing session/root-file path", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-root-"));
    const store = new WorkspaceStore(root);
    await store.writeBytes("root.png", Uint8Array.from([1, 2, 3]));
    await store.writeBytes("session-B/secret.png", Uint8Array.from([9, 9, 9]));

    expect([...await store.readBytesWithRootFallback("session-A/root.png")]).toEqual([1, 2, 3]);
    await expect(store.readBytesWithRootFallback("session-A/session-B/secret.png")).rejects.toMatchObject({ code: "ENOENT" });

    await rm(root, { recursive: true, force: true });
  });

  it("writes long single-line and empty exports atomically", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const store = new WorkspaceStore(root);
    const longLine = "x".repeat(1024 * 1024);
    await store.writeStream("exports/long.csv", async (write) => write(longLine));
    await store.writeStream("exports/empty.csv", async () => undefined);
    expect(await readFile(join(root, "exports", "long.csv"), "utf8")).toBe(longLine);
    expect((await lstat(join(root, "exports", "empty.csv"))).size).toBe(0);
    expect((await readdir(join(root, "exports"))).some((name) => name.endsWith(".tmp"))).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it("rejects an external symlinked parent without writing outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const outside = await mkdtemp(join(tmpdir(), "data-agent-workspace-outside-"));
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      await symlink(outside, join(root, "linked"), linkType);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
      if (process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
      throw error;
    }
    const store = new WorkspaceStore(root);
    const uploadSource = join(outside, "upload-source.txt");
    await writeFile(uploadSource, "must not escape", "utf8");
    await expect(store.writeStream("linked/export.csv", async (write) => write("must not escape"))).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
    await expect(store.write("linked/write.txt", "must not escape")).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
    await expect(store.upload(uploadSource, "linked/upload.txt")).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
    expect(existsSync(join(outside, "export.csv"))).toBe(false);
    expect(existsSync(join(outside, "write.txt"))).toBe(false);
    expect(existsSync(join(outside, "upload.txt"))).toBe(false);
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("rejects an external symlink created before promotion and cleans up the temporary file", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const outside = await mkdtemp(join(tmpdir(), "data-agent-workspace-outside-"));
    const outsideFile = join(outside, "result.csv");
    await writeFile(outsideFile, "original", "utf8");
    const target = join(root, "result.csv");
    try {
      await symlink(outsideFile, target);
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
      if (process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
      throw error;
    }
    const store = new WorkspaceStore(root);
    await expect(store.writeStream("result.csv", async (write) => write("must not follow"))).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
    expect(await readFile(outsideFile, "utf8")).toBe("original");
    expect((await readdir(root)).some((name) => name.endsWith(".tmp"))).toBe(false);
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("rejects a symlink created while an export is streaming and cleans up", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const outside = await mkdtemp(join(tmpdir(), "data-agent-workspace-outside-"));
    const outsideFile = join(outside, "result.csv");
    await writeFile(outsideFile, "original", "utf8");
    const target = join(root, "result.csv");
    const store = new WorkspaceStore(root);
    await expect(store.writeStream("result.csv", async (write) => {
      await write("partial");
      await symlink(outsideFile, target);
    })).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
    expect(await readFile(outsideFile, "utf8")).toBe("original");
    expect((await readdir(root)).some((name) => name.endsWith(".tmp"))).toBe(false);
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("cleans up a partial export when cancelled", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-"));
    const store = new WorkspaceStore(root);
    const controller = new AbortController();
    await expect(store.writeStream("cancelled.csv", async (write) => {
      await write("partial");
      controller.abort();
      await write("not written");
    }, controller.signal)).rejects.toThrow("EXPORT_CANCELLED");
    expect(existsSync(join(root, "cancelled.csv"))).toBe(false);
    expect((await readdir(root)).some((name) => name.endsWith(".tmp"))).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it("blocks normalized, nested, and audit private paths across all operations", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-private-"));
    const outside = await mkdtemp(join(tmpdir(), "data-agent-workspace-upload-src-"));
    const store = new WorkspaceStore(root);
    await mkdir(join(root, ".data-agent-private"), { recursive: true });
    await mkdir(join(root, "session-a", ".data-agent-private"), { recursive: true });
    await writeFile(join(root, ".data-agent-private", "audit-marker.txt"), "secret-root", "utf8");
    await writeFile(join(root, "session-a", ".data-agent-private", "session-marker.txt"), "secret-session", "utf8");
    await writeFile(join(root, "events.audit.log"), "audit-data", "utf8");
    await writeFile(join(root, "public.txt"), "public-data", "utf8");
    const uploadSource = join(outside, "source.txt");
    await writeFile(uploadSource, "upload-data", "utf8");

    const privatePaths = [
      ".data-agent-private",
      "./.data-agent-private/audit-marker.txt",
      "sub/../.data-agent-private/audit-marker.txt",
      "session-a\\..\\.data-agent-private\\audit-marker.txt",
      "session-a/.data-agent-private/session-marker.txt",
      "events.audit.log",
      "sub/../events.audit.log",
    ];

    for (const target of privatePaths) {
      await expect(store.read(target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.readBytes(target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.readRange(target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.sha256(target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.write(target, "overwrite")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.writeBytes(target, Uint8Array.from([1]))).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.writeStream(target, async (write) => write("overwrite"))).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.upload(uploadSource, target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.copy("public.txt", target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.copy(target, "leaked.txt")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.promote("public.txt", target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.promote(target, "leaked.txt")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.delete(target)).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
    }

    expect(await readFile(join(root, ".data-agent-private", "audit-marker.txt"), "utf8")).toBe("secret-root");
    expect(await readFile(join(root, "session-a", ".data-agent-private", "session-marker.txt"), "utf8")).toBe("secret-session");
    expect(await readFile(join(root, "events.audit.log"), "utf8")).toBe("audit-data");
    expect(existsSync(join(root, "leaked.txt"))).toBe(false);

    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("restricts delete to regular non-protected files and rejects directories, root, and symlinks", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-workspace-delete-"));
    const outside = await mkdtemp(join(tmpdir(), "data-agent-workspace-delete-outside-"));
    try {
      const store = new WorkspaceStore(root);
      await store.write("reports/q4.md", "# Q4");
      await store.write("note.txt", "hello");
      await mkdir(join(root, ".data-agent-private"), { recursive: true });
      await writeFile(join(root, ".data-agent-private", "secret.txt"), "secret", "utf8");
      await mkdir(join(root, "nested", ".data-agent-private"), { recursive: true });
      await writeFile(join(root, "nested", ".data-agent-private", "token.json"), "{}", "utf8");
      await writeFile(join(root, "session.audit.log"), "audit", "utf8");
      await writeFile(join(outside, "external.txt"), "keep", "utf8");

      // Directories (including those containing protected files) and workspace root must not be deleted
      await expect(store.delete("reports")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete("reports/")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete("nested")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete(".")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete("./")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete("sub/..")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      await expect(store.delete("")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
      expect(existsSync(join(root, "reports", "q4.md"))).toBe(true);
      expect(existsSync(join(root, "nested", ".data-agent-private", "token.json"))).toBe(true);
      expect(existsSync(join(root, "note.txt"))).toBe(true);

      // Protected paths must be rejected and preserved
      await expect(store.delete(".data-agent-private")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.delete(".data-agent-private/secret.txt")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.delete("nested/.data-agent-private/token.json")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      await expect(store.delete("session.audit.log")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
      expect(existsSync(join(root, ".data-agent-private", "secret.txt"))).toBe(true);
      expect(existsSync(join(root, "nested", ".data-agent-private", "token.json"))).toBe(true);
      expect(existsSync(join(root, "session.audit.log"))).toBe(true);

      // Path escape must be rejected
      await expect(store.delete("../outside.txt")).rejects.toThrow("WORKSPACE_PATH_ESCAPE");

      // Symlinks (file symlink, symlink to private dir, symlink to outside dir) must be rejected
      const dirLinkType = process.platform === "win32" ? "junction" : "dir";
      let symlinksSupported = true;
      try {
        await symlink(join(root, "note.txt"), join(root, "note-link.txt"));
        await symlink(join(root, ".data-agent-private"), join(root, "private-alias"), dirLinkType);
        await symlink(outside, join(root, "outside-alias"), dirLinkType);
      } catch (error) {
        if (process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) {
          symlinksSupported = false;
        } else {
          throw error;
        }
      }
      if (symlinksSupported) {
        await expect(store.delete("note-link.txt")).rejects.toThrow("WORKSPACE_DELETE_NOT_FILE");
        await expect(store.delete("private-alias/secret.txt")).rejects.toThrow("PRIVATE_WORKSPACE_PATH");
        await expect(store.delete("outside-alias/external.txt")).rejects.toThrow("WORKSPACE_SYMLINK_ESCAPE");
        expect(existsSync(join(root, "note.txt"))).toBe(true);
        expect(existsSync(join(root, ".data-agent-private", "secret.txt"))).toBe(true);
        expect(existsSync(join(outside, "external.txt"))).toBe(true);
      }

      // Regular files can be deleted
      await store.delete("reports/q4.md");
      expect(existsSync(join(root, "reports", "q4.md"))).toBe(false);
      expect(existsSync(join(root, "reports"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("normalizeWorkspacePath", () => {
  it("normalizes legitimate root, session, and nested session paths", () => {
    expect(normalizeWorkspacePath("chart.png")).toEqual({
      normalizedPath: "chart.png",
      segments: ["chart.png"],
    });
    expect(normalizeWorkspacePath("session-a/chart.png")).toEqual({
      normalizedPath: "session-a/chart.png",
      segments: ["session-a", "chart.png"],
      sessionId: "session-a",
    });
    expect(normalizeWorkspacePath("session-a\\exports\\report.csv")).toEqual({
      normalizedPath: "session-a/exports/report.csv",
      segments: ["session-a", "exports", "report.csv"],
      sessionId: "session-a",
    });
  });

  it("rejects traversal segments, leading slashes, control characters, and invalid session IDs", () => {
    for (const invalid of [
      "",
      ".",
      "..",
      "session-a/../session-b/audit-marker.txt",
      "session-a\\..\\session-b\\audit-marker.txt",
      "session-a/./owned.txt",
      "/session-b/audit-marker.txt",
      "\\session-b\\audit-marker.txt",
      "C:/session-b/audit-marker.txt",
      "session-a//owned.txt",
      "session-a/",
      "session-a/owned.txt\0",
      "session-a/owned\n.txt",
      ".data-agent-private/secret.txt",
      "-bad-session/file.txt",
    ]) {
      expect(() => normalizeWorkspacePath(invalid), `expected rejection for ${JSON.stringify(invalid)}`).toThrow();
    }
  });
});
