import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { JsonlSessionRepo, TODO_CONTEXT } from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";
import { PiSessionAnsweringStore } from "./pi-session-answering-store.js";
import type { BusinessContext, QueryTaskRecord } from "../answering/model.js";

const context: BusinessContext = { principal: { id: "user-1" }, sessionId: "session-1", lane: "main", operationId: "op-1", invocationId: "inv-1" };

const task = (taskId: string, revision: number): QueryTaskRecord => ({
  taskId, sessionId: "session-1", principalId: "user-1", requestId: `request-${taskId}`, currentRevisionId: `${taskId}-r${revision}`,
} as unknown as QueryTaskRecord);

async function withSession<T>(run: (session: Awaited<ReturnType<JsonlSessionRepo["create"]>>, root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(process.cwd(), ".tmp-answering-records-"));
  try {
    const repo = new JsonlSessionRepo({ fileSystem: new NodeExecutionEnv({ cwd: root }), sessionsRoot: root });
    return await run(await repo.create({ cwd: root, id: "session-1" }, TODO_CONTEXT), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Every Answering Value write recorded in the session file, as namespace/key. */
async function answeringWrites(root: string): Promise<string[]> {
  const writes: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.name.endsWith(".jsonl")) {
        for (const line of (await readFile(path, "utf8")).split("\n").filter(Boolean)) {
          const parsed = JSON.parse(line) as unknown;
          for (const op of (Array.isArray(parsed) ? parsed : [parsed]) as Array<{ kind?: string; op?: string; namespace?: string; key?: string }>) {
            if (op.kind === "value" && op.namespace === "data-agent.answering.v3.records") writes.push(`${op.op} ${op.namespace}/${op.key}`);
          }
        }
      }
    }
  };
  await visit(root);
  return writes;
}

describe("PiSessionAnsweringStore", () => {
  it("writes only the records a transaction changed", async () => {
    await withSession(async (session, root) => {
      const store = new PiSessionAnsweringStore(session);
      await store.transact((state) => { state.putTask(task("t1", 1)); state.putTask(task("t2", 1)); }, context);
      const first = await answeringWrites(root);
      expect(first).toEqual(["set data-agent.answering.v3.records/task/t1", "set data-agent.answering.v3.records/task/t2"]);

      await store.transact((state) => { state.putTask(task("t2", 2)); }, context);
      expect((await answeringWrites(root)).slice(first.length)).toEqual(["set data-agent.answering.v3.records/task/t2"]);

      // Nothing changed, nothing written.
      const count = (await answeringWrites(root)).length;
      await store.transact((state) => { state.putTask(task("t2", 2)); }, context);
      expect(await answeringWrites(root)).toHaveLength(count);
    });
  });

  it("keeps the order records were first stored in, also across updates and a reload", async () => {
    await withSession(async (session) => {
      const store = new PiSessionAnsweringStore(session);
      for (const id of ["tz", "ta", "tm"]) await store.transact((state) => { state.putTask(task(id, 1)); }, context);
      await store.transact((state) => { state.putTask(task("tz", 2)); }, context);
      const reloaded = new PiSessionAnsweringStore(session);
      expect((await reloaded.list(context)).map((record) => [record.taskId, record.currentRevisionId])).toEqual([["tz", "tz-r2"], ["ta", "ta-r1"], ["tm", "tm-r1"]]);
    });
  });

  it("keeps ids with a slash apart, and their records with their task", async () => {
    await withSession(async (session) => {
      const store = new PiSessionAnsweringStore(session);
      const evidence = (id: string) => ({ id, kind: "note" }) as never;
      await store.transact((state) => {
        state.putTask(task("a/b", 1));
        state.putTask(task("a", 1));
        state.appendEvidence("a/b" as never, evidence("c"));
        state.appendEvidence("a" as never, evidence("b/c"));
      }, context);
      const reloaded = new PiSessionAnsweringStore(session);
      const items = await reloaded.transact((state) => [state.listEvidence("a/b" as never).map((item) => item.id), state.listEvidence("a" as never).map((item) => item.id)], context);
      expect(items).toEqual([["c"], ["b/c"]]);
    });
  });

  it("does not call scanValues after initial hydration across transact, readTaskBundle, list, and listReferencedResultRefs", async () => {
    await withSession(async (session) => {
      let scanCalls = 0;
      const countedSession = {
        getValue: session.getValue.bind(session),
        scanValues: (...args: Parameters<typeof session.scanValues>) => {
          scanCalls += 1;
          return session.scanValues(...args);
        },
        mutate: (fn: Parameters<typeof session.mutate>[0], ctx: Parameters<typeof session.mutate>[1]) => session.mutate((mutator) => {
          const countedMutator = {
            ...mutator,
            getValue: mutator.getValue.bind(mutator),
            commit: mutator.commit.bind(mutator),
            scanValues: (...args: Parameters<typeof mutator.scanValues>) => {
              scanCalls += 1;
              return mutator.scanValues(...args);
            },
          };
          return fn(countedMutator as typeof mutator);
        }, ctx),
      } as unknown as typeof session;

      const store = new PiSessionAnsweringStore(countedSession);
      // Initial read on empty session hydrates once; subsequent reads do not re-scan.
      expect(await store.list(context)).toEqual([]);
      expect(scanCalls).toBe(1);
      expect(await store.list(context)).toEqual([]);
      expect(await store.listReferencedResultRefs(context)).toEqual([]);
      expect(scanCalls).toBe(1);

      // Writes and reads after initial hydration do not re-scan.
      await store.transact((state) => {
        state.putTask(task("t1", 1));
        state.putRevision({ revisionId: "t1-r1", taskId: "t1", requestId: "req-1", fields: {}, state: { state: "draft" }, createdAt: "2026-01-01T00:00:00Z" } as never);
        state.putCandidate({ candidateId: "c1", taskId: "t1", revisionId: "t1-r1", resultRef: "ref-1", queryHash: "q1", createdByInvocationId: "inv-1" } as never);
      }, context);
      await store.transact((state) => state.getTask("t1" as never), context);
      const bundle = await store.readTaskBundle("t1" as never, context);
      const tasks = await store.list(context);
      const refs = await store.listReferencedResultRefs(context);

      expect(bundle?.task.taskId).toBe("t1");
      expect(tasks.map((item) => item.taskId)).toEqual(["t1"]);
      expect(refs.map((item) => item.candidateId)).toEqual(["c1"]);
      expect(scanCalls).toBe(1);

      // Explicit invalidation triggers a single reload on the next operation.
      store.invalidate();
      expect((await store.list(context)).map((item) => item.taskId)).toEqual(["t1"]);
      expect(scanCalls).toBe(2);
      expect((await store.list(context)).map((item) => item.taskId)).toEqual(["t1"]);
      expect(scanCalls).toBe(2);
    });
  });

  it("leaves both the in-memory delegate and Pi Session unchanged when a transaction callback throws", async () => {
    await withSession(async (session, root) => {
      let scanCalls = 0;
      const countedSession = {
        getValue: session.getValue.bind(session),
        scanValues: (...args: Parameters<typeof session.scanValues>) => {
          scanCalls += 1;
          return session.scanValues(...args);
        },
        mutate: (fn: Parameters<typeof session.mutate>[0], ctx: Parameters<typeof session.mutate>[1]) => session.mutate((mutator) => {
          const countedMutator = {
            ...mutator,
            getValue: mutator.getValue.bind(mutator),
            commit: mutator.commit.bind(mutator),
            scanValues: (...args: Parameters<typeof mutator.scanValues>) => {
              scanCalls += 1;
              return mutator.scanValues(...args);
            },
          };
          return fn(countedMutator as typeof mutator);
        }, ctx),
      } as unknown as typeof session;

      const store = new PiSessionAnsweringStore(countedSession);
      await store.transact((state) => { state.putTask(task("t1", 1)); }, context);
      const writesBefore = await answeringWrites(root);
      expect(scanCalls).toBe(1);

      await expect(store.transact((state) => {
        state.putTask(task("t1", 2));
        state.putTask(task("t2", 1));
        throw new Error("ABORT_TX");
      }, context)).rejects.toThrow("ABORT_TX");

      expect(await answeringWrites(root)).toEqual(writesBefore);
      expect((await store.list(context)).map((item) => [item.taskId, item.currentRevisionId])).toEqual([["t1", "t1-r1"]]);
      // Warm cache stayed intact without forcing a reload.
      expect(scanCalls).toBe(1);

      const fresh = new PiSessionAnsweringStore(session);
      expect((await fresh.list(context)).map((item) => [item.taskId, item.currentRevisionId])).toEqual([["t1", "t1-r1"]]);
    });
  });

  it("reloads from Pi Session on the next operation after a failed commit", async () => {
    await withSession(async (session) => {
      let failNextCommit = false;
      let scanCalls = 0;
      const flakySession = {
        getValue: session.getValue.bind(session),
        scanValues: (...args: Parameters<typeof session.scanValues>) => {
          scanCalls += 1;
          return session.scanValues(...args);
        },
        mutate: (fn: Parameters<typeof session.mutate>[0], ctx: Parameters<typeof session.mutate>[1]) => session.mutate((mutator) => {
          const wrappedMutator = {
            ...mutator,
            getValue: mutator.getValue.bind(mutator),
            scanValues: (...args: Parameters<typeof mutator.scanValues>) => {
              scanCalls += 1;
              return mutator.scanValues(...args);
            },
            commit: async (...args: Parameters<typeof mutator.commit>) => {
              if (failNextCommit) {
                failNextCommit = false;
                throw new Error("COMMIT_FAILED");
              }
              return mutator.commit(...args);
            },
          };
          return fn(wrappedMutator as typeof mutator);
        }, ctx),
      } as unknown as typeof session;

      const store = new PiSessionAnsweringStore(flakySession);
      await store.transact((state) => { state.putTask(task("t1", 1)); }, context);
      expect(scanCalls).toBe(1);

      failNextCommit = true;
      await expect(store.transact((state) => {
        state.putTask(task("t1", 2));
        state.putTask(task("t2", 1));
      }, context)).rejects.toThrow("COMMIT_FAILED");

      expect((await store.list(context)).map((item) => [item.taskId, item.currentRevisionId])).toEqual([["t1", "t1-r1"]]);
      expect(scanCalls).toBe(2);
    });
  });
});
