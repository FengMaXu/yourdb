import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSqliteServer } from "./index.js";
import { DatabaseSync } from "node:sqlite";

describe("SQLite MCP server", () => {
  it("negotiates the contract, enforces limits, and blocks dangerous SQL", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-mcp-sqlite-"));
    const dbPath = join(root, "ref.sqlite3");
    const seed = new DatabaseSync(dbPath);
    seed.exec("CREATE TABLE sales (id INTEGER PRIMARY KEY, region TEXT, amount REAL)");
    seed.prepare("INSERT INTO sales (region, amount) VALUES (?, ?)").run("north", 10);
    seed.prepare("INSERT INTO sales (region, amount) VALUES (?, ?)").run("south", 20);
    seed.close();

    const { server, close } = createSqliteServer({ databasePath: dbPath });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const preview = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT * FROM sales", limit: 1 } });
    const payload = JSON.parse((preview.content as any)[0].text);
    expect(payload.rows).toHaveLength(1);
    expect(payload.truncated).toBe(true);
    expect(payload.contractVersion).toBe(1);

    const exportResult = await client.callTool({ name: "execute_query_export", arguments: { sql: "SELECT * FROM sales ORDER BY id" } });
    const exportPayload = JSON.parse((exportResult.content as any)[0].text);
    expect(exportPayload.rows).toHaveLength(2);
    expect(exportPayload.columns).toEqual(["id", "region", "amount"]);
    expect(exportPayload.truncated).toBe(false);

    const explain = await client.callTool({ name: "explain_query", arguments: { sql: "SELECT * FROM sales WHERE amount > 10" } });
    const explainPayload = JSON.parse((explain.content as any)[0].text);
    expect(explainPayload.columns).toContain("detail");
    expect(explainPayload.rows.length).toBeGreaterThan(0);

    const dangerous = await client.callTool({ name: "execute_query_preview", arguments: { sql: "DROP TABLE sales" } });
    const dangerousPayload = JSON.parse((dangerous.content as any)[0].text);
    expect(dangerousPayload.error.code).toBe("FORBIDDEN_SQL");
    expect(dangerousPayload.error.message).toContain("high-risk");
    const pragma = await client.callTool({ name: "execute_query_preview", arguments: { sql: "PRAGMA user_version" } });
    expect(JSON.parse((pragma.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    // The byte limit truncates exactly where serializing the whole preview would.
    const sized = JSON.parse(((await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT * FROM sales ORDER BY id", limit: 10, maxBytes: 1_536 } })).content as any)[0].text);
    expect(sized.rows).toHaveLength(2);
    expect(sized.truncated).toBe(false);

    const union = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT region FROM sales UNION ALL SELECT region FROM sales" } });
    expect(JSON.parse((union.content as any)[0].text).rows).toHaveLength(4);

    const schema = await client.callTool({ name: "get_schema", arguments: {} });
    const schemaPayload = JSON.parse((schema.content as any)[0].text);
    expect(schemaPayload.schema[0].table).toBe("sales");
    expect(schemaPayload.schema[0].columns[0].name).toBe("id");
    expect(schemaPayload.schema[0].primaryKey).toEqual(["id"]);

    const listedTools = await client.listTools();
    expect(listedTools.tools.some((tool) => tool.name === "export_query")).toBe(false);
    const forbiddenExport = await client.callTool({ name: "export_query", arguments: { sql: "SELECT * FROM sales" } });
    expect(forbiddenExport.isError).toBe(true);
    expect((forbiddenExport.content as any)[0].text).toContain("Tool export_query not found");

    await client.close();
    await close();
    await rm(root, { recursive: true, force: true });
  });

  it("describes tables whose names are not bare identifiers, and only SQLite's own tables are hidden", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-mcp-sqlite-"));
    const dbPath = join(root, "ref.sqlite3");
    const seed = new DatabaseSync(dbPath);
    seed.exec(`CREATE TABLE "Db-IMDB__Movie" (id INTEGER PRIMARY KEY, title TEXT UNIQUE);
      CREATE TABLE "it's" (movie_id INTEGER REFERENCES "Db-IMDB__Movie"(id));
      CREATE TABLE "implicit_ref" (movie_id INTEGER REFERENCES "Db-IMDB__Movie");
      CREATE TABLE "sqlite-sakila__actor" (actor_id INTEGER);
      CREATE VIEW titles AS SELECT title FROM "Db-IMDB__Movie";
      ANALYZE;`);
    seed.close();

    const { server, close } = createSqliteServer({ databasePath: dbPath });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const schema = JSON.parse(((await client.callTool({ name: "get_schema", arguments: {} })).content as any)[0].text).schema;
    expect(schema).toEqual([
      { table: "Db-IMDB__Movie", columns: expect.any(Array), primaryKey: ["id"], uniqueKeys: [["title"]] },
      { table: "it's", columns: expect.any(Array), foreignKeys: [{ columns: ["movie_id"], references: { table: "Db-IMDB__Movie", columns: ["id"] } }] },
      { table: "implicit_ref", columns: expect.any(Array), foreignKeys: [{ columns: ["movie_id"], references: { table: "Db-IMDB__Movie", columns: ["id"] } }] },
      { table: "sqlite-sakila__actor", columns: expect.any(Array) },
      { table: "titles", columns: [expect.objectContaining({ name: "title" })] },
    ]);
    await client.close();
    close();
    await rm(root, { recursive: true, force: true });
  });

  it("opens the file read-only and never creates a missing one", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-mcp-sqlite-"));
    const dbPath = join(root, "ref.sqlite3");
    const seed = new DatabaseSync(dbPath);
    seed.exec("CREATE TABLE sales (id INTEGER PRIMARY KEY)");
    seed.close();

    const { db, close } = createSqliteServer({ databasePath: dbPath });
    expect(() => db.exec("INSERT INTO sales (id) VALUES (1)")).toThrow(/readonly/);
    close();

    const missing = join(root, "missing.sqlite");
    expect(() => createSqliteServer({ databasePath: missing })).toThrow();
    expect(existsSync(missing)).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  const isWindowsSymlinkPermissionError = (error: unknown): boolean =>
    process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");

  const createPolicyFixture = async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-mcp-sqlite-policy-"));
    const allowedDir = join(root, "allowed");
    const deniedDir = join(root, "metadata");
    const outsideDir = join(root, "outside");
    await Promise.all([
      mkdir(allowedDir, { recursive: true }),
      mkdir(deniedDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ]);

    const seedDb = (filePath: string) => {
      const db = new DatabaseSync(filePath);
      db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
      db.close();
    };
    const allowedDb = join(allowedDir, "ok.sqlite");
    const deniedDb = join(deniedDir, "app.db");
    const outsideDb = join(outsideDir, "canary.sqlite");
    seedDb(allowedDb);
    seedDb(deniedDb);
    seedDb(outsideDb);

    return {
      root,
      allowedDir,
      deniedDir,
      outsideDir,
      allowedDb,
      deniedDb,
      outsideDb,
      cleanup: () => rm(root, { recursive: true, force: true }),
    };
  };

  it("refuses to open SQLite files outside allowedRoots or inside deniedPaths", async () => {
    const {
      root,
      allowedDir,
      deniedDir,
      allowedDb,
      deniedDb,
      outsideDb,
      cleanup,
    } = await createPolicyFixture();

    try {
      const ok = createSqliteServer({ databasePath: allowedDb, allowedRoots: [allowedDir], deniedPaths: [deniedDir] });
      ok.close();

      expect(() => createSqliteServer({ databasePath: outsideDb, allowedRoots: [allowedDir], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
      expect(() => createSqliteServer({ databasePath: deniedDb, allowedRoots: [root], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");

      // Defense-in-depth via environment variables when options omit allowedRoots/deniedPaths.
      const prevAllowed = process.env.DATA_AGENT_SQLITE_ALLOWED_DIRS;
      const prevDenied = process.env.DATA_AGENT_SQLITE_DENIED_PATHS;
      process.env.DATA_AGENT_SQLITE_ALLOWED_DIRS = [allowedDir].join(delimiter);
      process.env.DATA_AGENT_SQLITE_DENIED_PATHS = [deniedDir].join(delimiter);
      try {
        expect(() => createSqliteServer({ databasePath: outsideDb })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        expect(() => createSqliteServer({ databasePath: deniedDb })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        const envAllowed = createSqliteServer({ databasePath: allowedDb });
        envAllowed.close();
      } finally {
        if (prevAllowed === undefined) delete process.env.DATA_AGENT_SQLITE_ALLOWED_DIRS;
        else process.env.DATA_AGENT_SQLITE_ALLOWED_DIRS = prevAllowed;
        if (prevDenied === undefined) delete process.env.DATA_AGENT_SQLITE_DENIED_PATHS;
        else process.env.DATA_AGENT_SQLITE_DENIED_PATHS = prevDenied;
      }
    } finally {
      await cleanup();
    }
  });

  it("refuses to open SQLite files escaping through a directory link", async (ctx) => {
    const {
      allowedDir,
      deniedDir,
      outsideDir,
      cleanup,
    } = await createPolicyFixture();
    const escapeDirLink = join(allowedDir, "escape-dir");
    const deniedDirLink = join(allowedDir, "metadata-dir");
    const dirLinkType = process.platform === "win32" ? "junction" : "dir";

    try {
      try {
        await symlink(outsideDir, escapeDirLink, dirLinkType);
        await symlink(deniedDir, deniedDirLink, dirLinkType);
      } catch (error) {
        if (isWindowsSymlinkPermissionError(error)) {
          ctx.skip();
          return;
        }
        throw error;
      }

      expect(() => createSqliteServer({ databasePath: join(escapeDirLink, "canary.sqlite"), allowedRoots: [allowedDir], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
      expect(() => createSqliteServer({ databasePath: join(deniedDirLink, "app.db"), allowedRoots: [allowedDir], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
    } finally {
      await cleanup();
    }
  });

  it("refuses to open SQLite files escaping through file symlinks", async (ctx) => {
    const {
      allowedDir,
      deniedDir,
      deniedDb,
      outsideDb,
      cleanup,
    } = await createPolicyFixture();
    const escapeLink = join(allowedDir, "escape.sqlite");
    const deniedLink = join(allowedDir, "metadata-link.sqlite");

    try {
      try {
        await symlink(outsideDb, escapeLink, "file");
        await symlink(deniedDb, deniedLink, "file");
      } catch (error) {
        if (isWindowsSymlinkPermissionError(error)) {
          ctx.skip();
          return;
        }
        throw error;
      }

      expect(() => createSqliteServer({ databasePath: escapeLink, allowedRoots: [allowedDir], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
      expect(() => createSqliteServer({ databasePath: deniedLink, allowedRoots: [allowedDir], deniedPaths: [deniedDir] })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
    } finally {
      await cleanup();
    }
  });
});
