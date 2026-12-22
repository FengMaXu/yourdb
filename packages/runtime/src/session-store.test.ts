import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TODO_CONTEXT, type JsonlSessionRepo } from "@earendil-works/pi-agent-core";
import { PiJsonlSessionStore } from "./session-store.js";

function internalRepo(store: PiJsonlSessionStore): JsonlSessionRepo {
  return (store as unknown as { repo: JsonlSessionRepo }).repo;
}

describe("PiJsonlSessionStore", () => {
  it("creates and lists persisted Pi sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const session = await store.create({ userId: "local" });
      await session.native.setName("Analysis", TODO_CONTEXT);
      const sessions = await store.list();
      expect(sessions).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns cached session on warm hit without calling repo.list or repo.open", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const created = await store.create({ sessionId: "warm-session", userId: "local" });
      const listSpy = vi.spyOn(internalRepo(store), "list");
      const openSpy = vi.spyOn(internalRepo(store), "open");

      const opened = await store.openByAppSessionId("warm-session");

      expect(opened).toBe(created);
      expect(listSpy).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reopens a released session from the in-memory index without calling repo.list", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const created = await store.create({ sessionId: "reopen-session", userId: "local" });
      await created.native.setName("Before Release", TODO_CONTEXT);
      await created.native.close(TODO_CONTEXT);
      store.release("reopen-session");

      const listSpy = vi.spyOn(internalRepo(store), "list");
      const openSpy = vi.spyOn(internalRepo(store), "open");

      const reopened = await store.openByAppSessionId("reopen-session");

      expect(reopened).not.toBe(created);
      expect(reopened.id).toBe("reopen-session");
      expect(await reopened.native.getName(TODO_CONTEXT)).toBe("Before Release");
      expect(listSpy).not.toHaveBeenCalled();
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("scans disk once on cold miss and indexes all discovered sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const writer = new PiJsonlSessionStore(root);
      const first = await writer.create({ sessionId: "cold-1", userId: "local" });
      const second = await writer.create({ sessionId: "cold-2", userId: "local" });
      await first.native.close(TODO_CONTEXT);
      await second.native.close(TODO_CONTEXT);
      await writer.close();

      const reader = new PiJsonlSessionStore(root);
      const listSpy = vi.spyOn(internalRepo(reader), "list");
      const openSpy = vi.spyOn(internalRepo(reader), "open");

      const openedFirst = await reader.openByAppSessionId("cold-1");
      expect(openedFirst.id).toBe("cold-1");
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledTimes(1);

      const openedSecond = await reader.openByAppSessionId("cold-2");
      expect(openedSecond.id).toBe("cold-2");
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledTimes(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("evicts stale index entry and throws SESSION_NOT_FOUND when file is deleted externally", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const created = await store.create({ sessionId: "deleted-session", userId: "local" });
      const sessionPath = created.native.metadata.path as string;
      await created.native.close(TODO_CONTEXT);
      store.release("deleted-session");

      await rm(sessionPath, { force: true });

      const listSpy = vi.spyOn(internalRepo(store), "list");
      await expect(store.openByAppSessionId("deleted-session")).rejects.toThrow("SESSION_NOT_FOUND: deleted-session");
      expect(listSpy).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("evicts stale index entry and discovers relocated file via fallback scan", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const created = await store.create({ sessionId: "relocated-session", userId: "local" });
      const oldPath = created.native.metadata.path as string;
      const newPath = join(dirname(oldPath), "relocated_relocated-session.jsonl");
      await created.native.close(TODO_CONTEXT);
      store.release("relocated-session");

      await rename(oldPath, newPath);

      const listSpy = vi.spyOn(internalRepo(store), "list");
      const reopened = await store.openByAppSessionId("relocated-session");
      expect(reopened.id).toBe("relocated-session");
      expect(reopened.native.metadata.path).toBe(newPath);
      expect(listSpy).toHaveBeenCalledTimes(1);

      await reopened.native.close(TODO_CONTEXT);
      store.release("relocated-session");
      const reopenedAgain = await store.openByAppSessionId("relocated-session");
      expect(reopenedAgain.native.metadata.path).toBe(newPath);
      expect(listSpy).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("throws SESSION_NOT_FOUND for unknown session ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      await expect(store.openByAppSessionId("does-not-exist")).rejects.toThrow("SESSION_NOT_FOUND: does-not-exist");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears both opened and metadata index caches on close", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-sessions-"));
    try {
      const store = new PiJsonlSessionStore(root);
      const created = await store.create({ sessionId: "close-session", userId: "local" });
      await created.native.close(TODO_CONTEXT);
      await store.close();

      const internal = store as unknown as {
        opened: Map<string, unknown>;
        metadataIndex: Map<string, unknown>;
      };
      expect(internal.opened.size).toBe(0);
      expect(internal.metadataIndex.size).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
