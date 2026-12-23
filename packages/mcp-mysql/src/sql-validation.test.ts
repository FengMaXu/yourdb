import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import mysql from "mysql2";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMysqlReferenceServer, validateReadOnlySql } from "./index.js";

const VARCHAR = 253;
const markerColumns = [
  {
    catalog: "def",
    schema: "",
    table: "",
    orgTable: "",
    name: "value",
    orgName: "value",
    characterSet: 33,
    columnLength: 255,
    columnType: VARCHAR,
    flags: 0,
    decimals: 0,
  },
];

function createRecordingMysqlServer(receivedQueries: string[]) {
  const server = (mysql as unknown as { createServer(handler: (conn: any) => void): any }).createServer((conn) => {
    conn.serverHandshake({
      protocolVersion: 10,
      serverVersion: "8.0.36",
      connectionId: 42,
      statusFlags: 2,
      characterSet: 8,
      capabilityFlags: 0xffffff,
    });
    conn.on("error", () => undefined);
    conn.on("query", (sql: string) => {
      receivedQueries.push(sql);
      conn.sequenceId = 1;
      if (/^(START TRANSACTION READ ONLY|COMMIT|ROLLBACK)$/i.test(sql.trim())) {
        conn.writeOk();
        return;
      }
      if (sql.includes("FORCE_SQL_ERROR")) {
        conn.writeError({ code: 1064, message: "Forced syntax error for test" });
        return;
      }
      conn.writeColumns(markerColumns);
      conn.writeTextRow(["ok"]);
      conn.writeEof();
    });
  });
  return server;
}

describe("validateReadOnlySql", () => {
  it("allows valid read-only queries for preview, export, and explain", () => {
    expect(validateReadOnlySql("SELECT 1", "preview")).toEqual({ ok: true, sql: "SELECT 1", isIntrospection: false });
    expect(validateReadOnlySql("SELECT 1;", "preview")).toEqual({ ok: true, sql: "SELECT 1", isIntrospection: false });
    expect(validateReadOnlySql("WITH cte AS (SELECT 1 AS n) SELECT * FROM cte", "preview")).toMatchObject({ ok: true, isIntrospection: false });
    expect(validateReadOnlySql("WITH cte AS (SELECT 1 AS n) SELECT * FROM cte", "export")).toMatchObject({ ok: true, isIntrospection: false });
    expect(validateReadOnlySql("WITH cte AS (SELECT 1 AS n) SELECT * FROM cte", "explain")).toMatchObject({ ok: true, isIntrospection: false });
    expect(validateReadOnlySql("SHOW TABLES", "preview")).toEqual({ ok: true, sql: "SHOW TABLES", isIntrospection: true });
    expect(validateReadOnlySql("DESCRIBE orders", "preview")).toEqual({ ok: true, sql: "DESCRIBE orders", isIntrospection: true });
    expect(validateReadOnlySql("DESC orders", "preview")).toEqual({ ok: true, sql: "DESC orders", isIntrospection: true });
    expect(validateReadOnlySql("/* header */ SHOW TABLES", "preview")).toEqual({ ok: true, sql: "/* header */ SHOW TABLES", isIntrospection: true });
    expect(validateReadOnlySql("-- leading comment\nSELECT 1", "export")).toMatchObject({ ok: true, isIntrospection: false });
    expect(validateReadOnlySql("# leading comment\nSELECT 1 -- trailing", "explain")).toMatchObject({ ok: true, isIntrospection: false });
    expect(validateReadOnlySql("SELECT 1--1", "preview")).toMatchObject({ ok: true, isIntrospection: false });
  });

  it("allows SHOW CREATE metadata queries, CHARACTER SET expressions, and REPLACE() string function calls", () => {
    // Metadata inspection using CREATE / CHARACTER SET
    expect(validateReadOnlySql("SHOW CREATE TABLE employees", "preview")).toEqual({
      ok: true,
      sql: "SHOW CREATE TABLE employees",
      isIntrospection: true,
    });
    expect(validateReadOnlySql("SHOW /* c */ CREATE TABLE `employees`", "preview")).toMatchObject({
      ok: true,
      isIntrospection: true,
    });
    expect(validateReadOnlySql("SHOW CREATE VIEW active_employees", "preview")).toMatchObject({
      ok: true,
      isIntrospection: true,
    });
    expect(validateReadOnlySql("SHOW CREATE DATABASE app_db", "preview")).toMatchObject({
      ok: true,
      isIntrospection: true,
    });
    expect(validateReadOnlySql("SHOW CHARACTER SET", "preview")).toEqual({
      ok: true,
      sql: "SHOW CHARACTER SET",
      isIntrospection: true,
    });
    expect(validateReadOnlySql("SHOW CHARACTER SET LIKE 'utf8%'", "preview")).toMatchObject({
      ok: true,
      isIntrospection: true,
    });

    // Read-only CHARACTER SET expressions and REPLACE() calls across preview, export, and explain
    const readOnlyExpressions = [
      "SELECT CAST(name AS CHAR CHARACTER SET utf8mb4) FROM employees",
      "SELECT CAST(name AS CHAR(64) CHARACTER /* c */ SET utf8mb4) FROM employees",
      "SELECT CONVERT(name, CHAR CHARACTER SET utf8mb4) FROM employees",
      "SELECT REPLACE(name, 'a', 'b') FROM employees",
      "SELECT REPLACE (name, 'a', 'b') FROM employees WHERE s = 'delete' -- update",
      "SELECT REPLACE /* c */ (name, 'a', 'b') FROM employees",
      "WITH cleaned AS (SELECT REPLACE(name, 'x', 'y') AS name FROM employees) SELECT CAST(name AS CHAR CHARACTER SET utf8mb4) FROM cleaned",
    ];
    for (const sql of readOnlyExpressions) {
      for (const mode of ["preview", "export", "explain"] as const) {
        expect(validateReadOnlySql(sql, mode), `${mode}: ${sql}`).toEqual({
          ok: true,
          sql,
          isIntrospection: false,
        });
      }
    }
  });

  it("preserves string literals and backtick identifiers containing keywords, parentheses, or semicolons", () => {
    expect(validateReadOnlySql("SELECT 'into outfile (test)' AS note", "preview")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT 'it''s a (delete); drop table' AS note", "export")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT 'escaped \\' quote (into dumpfile)' AS note", "explain")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT 'trailing backslash \\\\' AS note", "preview")).toMatchObject({ ok: true });
    expect(validateReadOnlySql('SELECT "into dumpfile (update); set" AS note', "preview")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT `delete`, `update`, `into` FROM `set`", "preview")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT `col``name` FROM `orders`", "preview")).toMatchObject({ ok: true });
  });

  it("rejects introspection statements in export and explain modes", () => {
    for (const mode of ["export", "explain"] as const) {
      expect(validateReadOnlySql("SHOW TABLES", mode)).toEqual({ ok: false });
      expect(validateReadOnlySql("SHOW CREATE TABLE employees", mode)).toEqual({ ok: false });
      expect(validateReadOnlySql("SHOW CHARACTER SET", mode)).toEqual({ ok: false });
      expect(validateReadOnlySql("DESCRIBE orders", mode)).toEqual({ ok: false });
      expect(validateReadOnlySql("DESC orders", mode)).toEqual({ ok: false });
    }
  });

  it("rejects derived-table breakouts, file output clauses, EXPLAIN ANALYZE, locking reads, and write statements", () => {
    const forbiddenCases = [
      "SELECT 'MYSQL_GUARD_MARKER' AS marker) __preview INTO/**/OUTFILE '/nonexistent/canary_marker.txt' #",
      "SELECT 'MYSQL_GUARD_MARKER' AS marker) __result INTO DUMPFILE '/nonexistent/canary_marker.bin' #",
      "ANALYZE SELECT 'MYSQL_GUARD_MARKER' AS marker INTO DUMPFILE '/nonexistent/canary_explain.bin'",
      "EXPLAIN ANALYZE SELECT 1",
      "SELECT 1 INTO OUTFILE '/tmp/out.txt'",
      "SELECT 1 INTO/**/OUTFILE '/tmp/out.txt'",
      "SELECT 1 INTO/*comment*/DUMPFILE '/tmp/out.bin'",
      "SELECT 1 INTO @var",
      "SELECT * FROM orders FOR UPDATE",
      "SELECT * FROM orders FOR/**/UPDATE",
      "SELECT * FROM orders FOR SHARE",
      "SELECT * FROM orders LOCK IN SHARE MODE",
      "SELECT * FROM orders LOCK/**/IN/**/SHARE/**/MODE",
      "SELECT 1) + (2",
      "SELECT (1 + 2",
      "SELECT 1)",
      "SELECT 1; SELECT 2",
      "SELECT 1; DROP TABLE orders",
      "SELECT 1 /*!50000 INTO OUTFILE '/tmp/x' */",
      "SELECT 1 /*! INTO OUTFILE '/tmp/x' */",
      "SELECT 'unterminated",
      'SELECT "unterminated',
      "SELECT `unterminated",
      "SELECT 1 /* unterminated",
      "SET @a = 1",
      "SET NAMES utf8mb4",
      "SELECT 1 FROM employees SET @a = 1",
      "SELECT 1; SET @a = 1",
      "CREATE TABLE t (id INT)",
      "SHOW TABLES CREATE",
      "SHOW CREATE TABLE employees; DROP TABLE employees",
      "SELECT 1 FROM (CREATE TABLE t (id INT))",
      "REPLACE INTO employees VALUES (1, 'a')",
      "WITH x AS (SELECT 1) REPLACE INTO t SELECT * FROM x",
      "WITH x AS (SELECT 1) REPLACE t VALUES (1)",
      "REPLACE('abc', 'a', 'b')",
      "LOAD DATA INFILE '/etc/passwd' INTO TABLE t",
      "SELECT LOAD_FILE('/etc/passwd')",
      "DELETE FROM orders",
      "UPDATE orders SET amount = 0",
      "INSERT INTO orders VALUES (1)",
      "DROP TABLE orders",
      "TRUNCATE TABLE orders",
      "ALTER TABLE orders ADD COLUMN x INT",
      "CALL dangerous_proc()",
      "(SELECT 1)",
      "/* only a comment */",
      "   ",
      ";;;",
    ];

    for (const sql of forbiddenCases) {
      for (const mode of ["preview", "export", "explain"] as const) {
        expect(validateReadOnlySql(sql, mode), `${mode}: ${sql}`).toEqual({ ok: false });
      }
    }
  });
});

describe("MySQL MCP server read-only enforcement over wire protocol", () => {
  const receivedQueries: string[] = [];
  let server: any;
  let port = 0;

  beforeAll(async () => {
    server = createRecordingMysqlServer(receivedQueries);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server._server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    receivedQueries.length = 0;
  });

  async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    const { server: mcp, close } = await createMysqlReferenceServer({
      host: "127.0.0.1",
      port,
      user: "u",
      password: "p",
      database: "d",
    });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
    try {
      return await fn(client);
    } finally {
      await client.close();
      await close();
    }
  }

  it("blocks derived-table breakouts, INTO DUMPFILE, and EXPLAIN ANALYZE before transmitting anything to MySQL", async () => {
    await withClient(async (client) => {
      const preview = await client.callTool({
        name: "execute_query_preview",
        arguments: {
          sql: "SELECT 'MYSQL_GUARD_MARKER' AS marker) __preview INTO/**/OUTFILE '/nonexistent/canary_marker.txt' #",
          limit: 1,
        },
      });
      expect(JSON.parse((preview.content as any)[0].text)).toEqual({ error: { code: "FORBIDDEN_SQL" } });

      const exportRes = await client.callTool({
        name: "execute_query_export",
        arguments: {
          sql: "SELECT 'MYSQL_GUARD_MARKER' AS marker) __result INTO DUMPFILE '/nonexistent/canary_marker.bin' #",
          maxRows: 5,
        },
      });
      expect(JSON.parse((exportRes.content as any)[0].text)).toEqual({ error: { code: "FORBIDDEN_SQL" } });

      const explainRes = await client.callTool({
        name: "explain_query",
        arguments: {
          sql: "ANALYZE SELECT 'MYSQL_GUARD_MARKER' AS marker INTO DUMPFILE '/nonexistent/canary_explain.bin'",
        },
      });
      expect(JSON.parse((explainRes.content as any)[0].text)).toEqual({ error: { code: "FORBIDDEN_SQL" } });
    });

    expect(receivedQueries).toEqual([]);
  });

  it("wraps execute_query_preview, explain_query, and execute_query_export in START TRANSACTION READ ONLY ... COMMIT", async () => {
    await withClient(async (client) => {
      // Preview SELECT
      receivedQueries.length = 0;
      const preview = await client.callTool({
        name: "execute_query_preview",
        arguments: { sql: "SELECT 'ok' AS value", limit: 5 },
      });
      expect(JSON.parse((preview.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SELECT * FROM (SELECT 'ok' AS value\n) __preview",
        "COMMIT",
      ]);

      // Preview SHOW TABLES (introspection)
      receivedQueries.length = 0;
      const show = await client.callTool({
        name: "execute_query_preview",
        arguments: { sql: "SHOW TABLES", limit: 5 },
      });
      expect(JSON.parse((show.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SHOW TABLES",
        "COMMIT",
      ]);

      // Preview SHOW CREATE TABLE (introspection)
      receivedQueries.length = 0;
      const showCreate = await client.callTool({
        name: "execute_query_preview",
        arguments: { sql: "SHOW CREATE TABLE employees", limit: 5 },
      });
      expect(JSON.parse((showCreate.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SHOW CREATE TABLE employees",
        "COMMIT",
      ]);

      // Preview CAST(... CHARACTER SET ...) and REPLACE(...)
      receivedQueries.length = 0;
      const castReplace = await client.callTool({
        name: "execute_query_preview",
        arguments: { sql: "SELECT REPLACE(CAST(name AS CHAR CHARACTER SET utf8mb4), 'a', 'b') AS value FROM employees", limit: 5 },
      });
      expect(JSON.parse((castReplace.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SELECT * FROM (SELECT REPLACE(CAST(name AS CHAR CHARACTER SET utf8mb4), 'a', 'b') AS value FROM employees\n) __preview",
        "COMMIT",
      ]);

      // EXPLAIN SELECT
      receivedQueries.length = 0;
      const explain = await client.callTool({
        name: "explain_query",
        arguments: { sql: "SELECT 'ok' AS value" },
      });
      expect(JSON.parse((explain.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "EXPLAIN SELECT 'ok' AS value",
        "COMMIT",
      ]);

      // Export WITH CTE
      receivedQueries.length = 0;
      const exported = await client.callTool({
        name: "execute_query_export",
        arguments: { sql: "WITH c AS (SELECT 'ok' AS value) SELECT * FROM c", maxRows: 5 },
      });
      expect(JSON.parse((exported.content as any)[0].text).rows).toEqual([{ value: "ok" }]);
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SELECT * FROM (WITH c AS (SELECT 'ok' AS value) SELECT * FROM c\n) __result LIMIT 6",
        "COMMIT",
      ]);
    });
  });

  it("rolls back the read-only transaction when a query fails", async () => {
    await withClient(async (client) => {
      // Preview error
      receivedQueries.length = 0;
      const previewErr = await client.callTool({
        name: "execute_query_preview",
        arguments: { sql: "SELECT 'FORCE_SQL_ERROR' AS value", limit: 5 },
      });
      expect(JSON.parse((previewErr.content as any)[0].text).error.code).toBe("QUERY_FAILED");
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SELECT * FROM (SELECT 'FORCE_SQL_ERROR' AS value\n) __preview",
        "ROLLBACK",
      ]);

      // Explain error
      receivedQueries.length = 0;
      const explainErr = await client.callTool({
        name: "explain_query",
        arguments: { sql: "SELECT 'FORCE_SQL_ERROR' AS value" },
      });
      expect(JSON.parse((explainErr.content as any)[0].text).error.code).toBe("EXPLAIN_FAILED");
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "EXPLAIN SELECT 'FORCE_SQL_ERROR' AS value",
        "ROLLBACK",
      ]);

      // Export error
      receivedQueries.length = 0;
      const exportErr = await client.callTool({
        name: "execute_query_export",
        arguments: { sql: "SELECT 'FORCE_SQL_ERROR' AS value", maxRows: 5 },
      });
      expect(JSON.parse((exportErr.content as any)[0].text).error.code).toBe("QUERY_FAILED");
      expect(receivedQueries).toEqual([
        "START TRANSACTION READ ONLY",
        "SELECT * FROM (SELECT 'FORCE_SQL_ERROR' AS value\n) __result LIMIT 6",
        "ROLLBACK",
      ]);
    });
  });
});
