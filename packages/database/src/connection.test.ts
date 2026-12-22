import { afterAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import {
  createConfiguredQueryExecutor,
  databaseConnectionFrom,
  databaseExecutorOptions,
  resolveWebHostSqlitePolicy,
  testDatabaseConnection,
  type DatabaseServers,
  type SqlitePathPolicy,
} from "./connection.js";

const servers: DatabaseServers = {
  mysql: { command: "node", args: ["mysql-server.js"], env: { BASE: "1" } },
  postgres: { command: "node", args: ["pg-server.js"] },
  sqlite: { command: "node", args: ["sqlite-server.js"] },
};

describe("databaseConnectionFrom", () => {
  it("treats a connection saved without a driver as MySQL", () => {
    expect(databaseConnectionFrom({ host: "db", port: "3307", user: "u", password: "", database: "sales" }))
      .toEqual({ driver: "mysql", host: "db", port: 3307, user: "u", password: "", database: "sales" });
  });

  it("refuses an unknown driver instead of connecting it as MySQL", () => {
    expect(() => databaseConnectionFrom({ driver: "oracle" })).toThrow("UNSUPPORTED_DATABASE_DRIVER: oracle");
  });

  it("refuses a port it cannot use instead of falling back to the default", () => {
    for (const port of ["abc", 0, 70000, "3306.5"]) expect(() => databaseConnectionFrom({ host: "db", port })).toThrow("INVALID_DATABASE_PORT");
    expect(databaseConnectionFrom({ host: "db", port: "" })).toEqual({ driver: "mysql", host: "db" });
  });

  it("says no database is connected instead of dialing MySQL on localhost", () => {
    for (const settings of [undefined, {}, { provider: "openai", model: "m" }, { driver: "", host: " ", database: "" }]) {
      expect(() => databaseConnectionFrom(settings)).toThrow("DATABASE_NOT_CONFIGURED");
    }
  });

  it("reads a SQLite connection as its file alone and refuses one without a file", () => {
    expect(databaseConnectionFrom({ driver: "sqlite", host: "db", port: "3306", user: "u", password: "p", database: " C:/data/sales.sqlite " }))
      .toEqual({ driver: "sqlite", database: "C:/data/sales.sqlite" });
    for (const database of [undefined, "", "   "]) expect(() => databaseConnectionFrom({ driver: "sqlite", database })).toThrow("SQLITE_DATABASE_FILE_REQUIRED");
    for (const database of ["sales.sqlite", "data/sales.sqlite"]) expect(() => databaseConnectionFrom({ driver: "sqlite", database })).toThrow("SQLITE_DATABASE_PATH_NOT_ABSOLUTE");
  });

  it("keeps an empty password the user saved", () => {
    expect(databaseConnectionFrom({ driver: "postgres", password: "" })).toEqual({ driver: "postgres", password: "" });
  });
});

describe("databaseExecutorOptions", () => {
  it("starts the driver's MCP server with its credentials and dialect", () => {
    expect(databaseExecutorOptions({ driver: "postgres", host: "pg", port: 5433, user: "analyst", password: "secret", database: "sales" }, servers)).toEqual({
      command: "node",
      args: ["pg-server.js"],
      env: { DATA_AGENT_PG_HOST: "pg", DATA_AGENT_PG_PORT: "5433", DATA_AGENT_PG_USER: "analyst", DATA_AGENT_PG_PASSWORD: "secret", DATA_AGENT_PG_DATABASE: "sales" },
      dialect: "postgres",
      connectionId: "postgres:sales",
    });
    expect(databaseExecutorOptions({ driver: "mysql", database: "sales" }, servers)).toMatchObject({
      args: ["mysql-server.js"],
      env: { BASE: "1", DATA_AGENT_MYSQL_DATABASE: "sales" },
      dialect: "mysql",
    });
    expect(databaseExecutorOptions({ driver: "sqlite", database: "C:/data/sales.sqlite" }, servers)).toEqual({
      command: "node",
      args: ["sqlite-server.js"],
      env: { DATA_AGENT_SQLITE_DATABASE: "C:/data/sales.sqlite" },
      dialect: "sqlite",
      connectionId: "sqlite:C:/data/sales.sqlite",
    });
  });
});

describe("createConfiguredQueryExecutor", () => {
  const testHostPolicy = {
    allowLoopback: true,
    allowlist: ["db"],
    dnsLookup: async () => [{ address: "127.0.0.1", family: 4 as const }],
  };

  it("keeps the executor while the connection is unchanged and replaces it when the driver changes", async () => {
    let settings: Record<string, unknown> = { host: "db", database: "sales" };
    const configured = createConfiguredQueryExecutor({ readSettings: async () => settings, servers, outboundPolicy: testHostPolicy });
    const first = await configured.resolve();
    expect(first.dialect).toBe("mysql");
    expect(await configured.resolve()).toBe(first);
    settings = { ...settings, driver: "postgres" };
    const second = await configured.resolve();
    expect(second).not.toBe(first);
    expect(second.dialect).toBe("postgres");
    await configured.close();
  });

  it("applies concurrent resolves in call order, so a slow read of old settings cannot win", async () => {
    const reads = [
      { delayMs: 50, settings: { database: "old" } },
      { delayMs: 0, settings: { database: "new" } },
      { delayMs: 0, settings: { database: "new" } },
    ];
    const configured = createConfiguredQueryExecutor({
      readSettings: () => { const read = reads.shift()!; return new Promise((resolve) => setTimeout(() => resolve(read.settings), read.delayMs)); },
      servers,
      outboundPolicy: testHostPolicy,
    });
    const [first, second] = await Promise.all([configured.resolve(), configured.resolve()]);
    expect(first).not.toBe(second);
    // The newer settings stay current: resolving them again keeps the same executor.
    expect(await configured.resolve()).toBe(second);
    await configured.close();
  });
});

describe("testDatabaseConnection", () => {
  it("reports an unknown driver without starting a server", async () => {
    expect(await testDatabaseConnection({ driver: "oracle" }, servers)).toEqual({ success: false, message: "UNSUPPORTED_DATABASE_DRIVER: oracle" });
  });

  it("rejects loopback, private, cloud metadata, and DNS-resolved private hosts before launching an MCP server", async () => {
    const unreachableServers: DatabaseServers = {
      mysql: { command: "nonexistent-binary-must-not-spawn", args: [] },
      postgres: { command: "nonexistent-binary-must-not-spawn", args: [] },
      sqlite: { command: "nonexistent-binary-must-not-spawn", args: [] },
    };

    for (const host of ["127.0.0.1", "localhost", "10.0.0.8", "172.16.0.9", "192.168.1.5", "169.254.169.254", "::1", "fd00:ec2::254"]) {
      expect(() => databaseConnectionFrom({ driver: "postgres", host }), host).toThrow("OUTBOUND_TARGET_FORBIDDEN");
      const result = await testDatabaseConnection({ driver: "postgres", host }, unreachableServers);
      expect(result.success, host).toBe(false);
      expect(result.message, host).toContain("OUTBOUND_TARGET_FORBIDDEN");
    }

    // Omitted host defaults to 127.0.0.1 and is blocked before spawning under default Web Host policy.
    const omittedHost = await testDatabaseConnection({ driver: "mysql", database: "sales" }, unreachableServers);
    expect(omittedHost.success).toBe(false);
    expect(omittedHost.message).toContain("OUTBOUND_TARGET_FORBIDDEN");

    // Hostname resolving to a private IP is blocked before spawning.
    const dnsPrivate = await testDatabaseConnection(
      { driver: "postgres", host: "internal-db.example" },
      unreachableServers,
      { outboundPolicy: { allowLoopback: false, dnsLookup: async () => [{ address: "10.0.0.12", family: 4 }] } },
    );
    expect(dnsPrivate.success).toBe(false);
    expect(dnsPrivate.message).toContain("OUTBOUND_TARGET_FORBIDDEN");

    // Operator allowlist permits approved private host, while still blocking metadata.
    expect(databaseConnectionFrom(
      { driver: "postgres", host: "10.20.1.5", database: "sales" },
      { outboundPolicy: { allowLoopback: false, allowlist: ["10.20.0.0/16"] } },
    )).toEqual({ driver: "postgres", host: "10.20.1.5", database: "sales" });
    expect(() => databaseConnectionFrom(
      { driver: "postgres", host: "169.254.169.254" },
      { outboundPolicy: { allowLoopback: false, allowlist: ["169.254.169.254"] } },
    )).toThrow("OUTBOUND_TARGET_FORBIDDEN");

    // createConfiguredQueryExecutor also rejects forbidden hosts before starting a child process.
    const configured = createConfiguredQueryExecutor({
      readSettings: async () => ({ driver: "mysql", host: "10.0.0.5", database: "sales" }),
      servers: unreachableServers,
    });
    await expect(configured.resolve()).rejects.toThrow("OUTBOUND_TARGET_FORBIDDEN");
    await configured.close();
  });
});

describe("PostgreSQL through its contract MCP server", () => {
  const pgCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../mcp-pg/dist/cli.js");
  const pgServers: DatabaseServers = { ...servers, postgres: { command: process.execPath, args: [pgCli] } };
  const stops: Array<() => Promise<void>> = [];

  /**
   * One PGlite database behind a socket for each server process: right after a
   * client disconnects, the PGlite socket server resets the next connection,
   * which a real PostgreSQL does not.
   */
  const startDatabase = async () => {
    const db = new PGlite();
    const socket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
    await socket.start();
    stops.push(async () => { await socket.stop(); await db.close(); });
    await db.exec("CREATE TABLE orders (id INT PRIMARY KEY, amount NUMERIC); INSERT INTO orders VALUES (1, 10), (2, 20);");
    const port = Number(socket.getServerConn().split(":")[1]);
    return { port, settings: { driver: "postgres", host: "127.0.0.1", port, user: "postgres", database: "postgres" } };
  };

  afterAll(async () => {
    for (const stop of stops) await stop();
  });

  it("tests a PostgreSQL connection chosen in settings", async () => {
    const { port, settings } = await startDatabase();
    expect(await testDatabaseConnection(settings, pgServers, { outboundPolicy: { allowLoopback: true } }))
      .toEqual({ success: true, message: `PostgreSQL 连接成功（127.0.0.1:${port}/ postgres）` });
  }, 60_000);

  it("queries and describes a PostgreSQL database chosen in settings", async () => {
    const { settings } = await startDatabase();
    const configured = createConfiguredQueryExecutor({
      readSettings: async () => settings,
      servers: pgServers,
      outboundPolicy: { allowLoopback: true },
    });
    try {
      await expect(configured.check()).resolves.toBeUndefined();
      const executor = await configured.resolve();
      expect(await executor.run("SELECT id, amount FROM orders ORDER BY id", 10, { kind: "result" })).toEqual({ columns: ["id", "amount"], rows: [[1, "10"], [2, "20"]], truncated: false });
      expect(await executor.getSchema()).toMatchObject({ connectionId: "postgres:postgres", dialect: "postgres", tables: [{ name: "orders", columns: ["id", "amount"], primaryKey: ["id"] }] });
    } finally {
      await configured.close();
    }
  }, 60_000);
});

describe("SQLite through its contract MCP server", () => {
  const sqliteCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../mcp-sqlite/dist/cli.js");
  const sqliteServers: DatabaseServers = { ...servers, sqlite: { command: process.execPath, args: [sqliteCli] } };

  it("tests, queries and describes a SQLite file chosen in settings", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "data-agent-sqlite-"));
    const file = path.join(root, "sales.sqlite");
    const seed = new DatabaseSync(file);
    seed.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, amount REAL); INSERT INTO orders VALUES (1, 10), (2, 20);");
    seed.close();
    const settings = { driver: "sqlite", database: file };
    const configured = createConfiguredQueryExecutor({ readSettings: async () => settings, servers: sqliteServers });
    try {
      expect(await testDatabaseConnection(settings, sqliteServers)).toEqual({ success: true, message: `SQLite 连接成功（${file}）` });
      const executor = await configured.resolve();
      expect(await executor.run("SELECT id, amount FROM orders ORDER BY id", 10, { kind: "result" })).toEqual({ columns: ["id", "amount"], rows: [[1, 10], [2, 20]], truncated: false });
      expect(await executor.getSchema()).toMatchObject({ connectionId: `sqlite:${file}`, dialect: "sqlite", tables: [{ name: "orders", columns: ["id", "amount"], primaryKey: ["id"] }] });
    } finally {
      await configured.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("reports a missing file instead of creating an empty database", async () => {
    const file = path.join(tmpdir(), `data-agent-missing-${process.pid}.sqlite`);
    const result = await testDatabaseConnection({ driver: "sqlite", database: file }, sqliteServers);
    expect(result.success).toBe(false);
    expect(result.message).toContain("SQLite 连接失败");
    expect(existsSync(file)).toBe(false);
  }, 60_000);

  const isWindowsSymlinkPermissionError = (error: unknown): boolean =>
    process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");

  const createSqlitePolicyFixture = async () => {
    const root = await mkdtemp(path.join(tmpdir(), "data-agent-sqlite-policy-"));
    const dataRoot = path.join(root, "data");
    const samplesDir = path.join(dataRoot, "samples");
    const databasesDir = path.join(dataRoot, "databases");
    const metadataDir = path.join(dataRoot, "metadata");
    const outsideDir = path.join(root, "outside");
    await Promise.all([
      mkdir(samplesDir, { recursive: true }),
      mkdir(databasesDir, { recursive: true }),
      mkdir(metadataDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ]);

    const seedDb = (filePath: string, table: string) => {
      const db = new DatabaseSync(filePath);
      db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY); INSERT INTO ${table} VALUES (1);`);
      db.close();
    };

    const allowedFile = path.join(databasesDir, "sales.sqlite");
    const sampleFile = path.join(samplesDir, "demo.sqlite");
    const metadataFile = path.join(metadataDir, "app.db");
    const outsideFile = path.join(outsideDir, "canary.sqlite");
    seedDb(allowedFile, "sales");
    seedDb(sampleFile, "demo");
    seedDb(metadataFile, "auth_users");
    seedDb(outsideFile, "secrets");

    return {
      dataRoot,
      databasesDir,
      metadataDir,
      outsideDir,
      allowedFile,
      sampleFile,
      metadataFile,
      outsideFile,
      policy: resolveWebHostSqlitePolicy(dataRoot, {}),
      cleanup: () => rm(root, { recursive: true, force: true }),
    };
  };

  it("enforces sqlitePolicy allowlist, denylist, traversal, and missing outside paths", async () => {
    const {
      dataRoot,
      databasesDir,
      metadataDir,
      outsideDir,
      allowedFile,
      sampleFile,
      metadataFile,
      outsideFile,
      policy,
      cleanup,
    } = await createSqlitePolicyFixture();
    const traversalPath = path.join(databasesDir, "..", "metadata", "app.db");
    const missingOutside = path.join(outsideDir, "missing-canary.sqlite");

    try {
      // Allowed files pass databaseConnectionFrom, testDatabaseConnection, and queryExecutor.
      expect(databaseConnectionFrom({ driver: "sqlite", database: allowedFile }, { sqlitePolicy: policy }).driver).toBe("sqlite");
      expect(databaseConnectionFrom({ driver: "sqlite", database: sampleFile }, { sqlitePolicy: policy }).driver).toBe("sqlite");
      const allowedTest = await testDatabaseConnection({ driver: "sqlite", database: allowedFile }, sqliteServers, { sqlitePolicy: policy });
      expect(allowedTest.success).toBe(true);

      // Forwarded env vars reach mcp-sqlite for defense-in-depth.
      const execOpts = databaseExecutorOptions({ driver: "sqlite", database: allowedFile }, sqliteServers, { sqlitePolicy: policy });
      expect(execOpts.env?.DATA_AGENT_SQLITE_ALLOWED_DIRS).toContain(databasesDir);
      expect(execOpts.env?.DATA_AGENT_SQLITE_DENIED_PATHS).toContain(metadataDir);

      // Forbidden paths are rejected synchronously with SQLITE_DATABASE_PATH_FORBIDDEN.
      const forbiddenPaths = [
        outsideFile,
        metadataFile,
        traversalPath,
        missingOutside,
        databasesDir,
      ];
      for (const candidate of forbiddenPaths) {
        expect(() => databaseConnectionFrom({ driver: "sqlite", database: candidate }, { sqlitePolicy: policy })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        const tested = await testDatabaseConnection({ driver: "sqlite", database: candidate }, sqliteServers, { sqlitePolicy: policy });
        expect(tested.success).toBe(false);
        expect(tested.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");
      }

      // Even if dataRoot itself is allowlisted, metadata/app.db remains denied.
      const broadPolicy: SqlitePathPolicy = { allowedRoots: [dataRoot], deniedPaths: [metadataDir] };
      expect(() => databaseConnectionFrom({ driver: "sqlite", database: metadataFile }, { sqlitePolicy: broadPolicy })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");

      // createConfiguredQueryExecutor rejects forbidden saved paths before starting mcp-sqlite.
      let savedSettings: Record<string, unknown> = { driver: "sqlite", database: outsideFile };
      const configured = createConfiguredQueryExecutor({
        readSettings: async () => savedSettings,
        servers: sqliteServers,
        sqlitePolicy: policy,
      });
      try {
        await expect(configured.resolve()).rejects.toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        savedSettings = { driver: "sqlite", database: metadataFile };
        await expect(configured.resolve()).rejects.toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        savedSettings = { driver: "sqlite", database: allowedFile };
        const executor = await configured.resolve();
        expect(await executor.run("SELECT id FROM sales", 10, { kind: "result" })).toEqual({ columns: ["id"], rows: [[1]], truncated: false });
      } finally {
        await configured.close();
      }
    } finally {
      await cleanup();
    }
  }, 60_000);

  it("rejects SQLite paths escaping through a directory link", async (ctx) => {
    const {
      databasesDir,
      metadataDir,
      outsideDir,
      policy,
      cleanup,
    } = await createSqlitePolicyFixture();
    const symlinkDirToOutside = path.join(databasesDir, "escape-dir");
    const symlinkDirToMetadata = path.join(databasesDir, "escape-metadata-dir");
    const dirLinkType = process.platform === "win32" ? "junction" : "dir";

    try {
      try {
        await symlink(outsideDir, symlinkDirToOutside, dirLinkType);
        await symlink(metadataDir, symlinkDirToMetadata, dirLinkType);
      } catch (error) {
        if (isWindowsSymlinkPermissionError(error)) {
          ctx.skip();
          return;
        }
        throw error;
      }

      for (const candidate of [
        path.join(symlinkDirToOutside, "canary.sqlite"),
        path.join(symlinkDirToMetadata, "app.db"),
      ]) {
        expect(() => databaseConnectionFrom({ driver: "sqlite", database: candidate }, { sqlitePolicy: policy })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        const tested = await testDatabaseConnection({ driver: "sqlite", database: candidate }, sqliteServers, { sqlitePolicy: policy });
        expect(tested.success).toBe(false);
        expect(tested.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");
      }
    } finally {
      await cleanup();
    }
  }, 60_000);

  it("rejects SQLite file symlinks and dangling symlinks escaping sqlitePolicy", async (ctx) => {
    const {
      databasesDir,
      outsideDir,
      metadataFile,
      outsideFile,
      policy,
      cleanup,
    } = await createSqlitePolicyFixture();
    const symlinkToOutside = path.join(databasesDir, "escape-outside.sqlite");
    const symlinkToMetadata = path.join(databasesDir, "escape-metadata.sqlite");
    const danglingSymlink = path.join(databasesDir, "dangling.sqlite");

    try {
      try {
        await symlink(outsideFile, symlinkToOutside, "file");
        await symlink(metadataFile, symlinkToMetadata, "file");
        await symlink(path.join(outsideDir, "does-not-exist.sqlite"), danglingSymlink, "file");
      } catch (error) {
        if (isWindowsSymlinkPermissionError(error)) {
          ctx.skip();
          return;
        }
        throw error;
      }

      for (const candidate of [symlinkToOutside, symlinkToMetadata, danglingSymlink]) {
        expect(() => databaseConnectionFrom({ driver: "sqlite", database: candidate }, { sqlitePolicy: policy })).toThrow("SQLITE_DATABASE_PATH_FORBIDDEN");
        const tested = await testDatabaseConnection({ driver: "sqlite", database: candidate }, sqliteServers, { sqlitePolicy: policy });
        expect(tested.success).toBe(false);
        expect(tested.message).toContain("SQLITE_DATABASE_PATH_FORBIDDEN");
      }
    } finally {
      await cleanup();
    }
  }, 60_000);
});
