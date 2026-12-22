import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import pg from "pg";
import { createPgReferenceServer, poolConfigFromEnv, validateReadOnlySql } from "./index.js";

interface CapturedFrame {
  readonly type: string;
  readonly sql: string;
}

/**
 * Lightweight TCP proxy that records PostgreSQL v3 frontend Query ('Q') and
 * Parse ('P') frames while forwarding bytes transparently to PGLiteSocketServer.
 */
async function startWireSnifferProxy(targetPort: number) {
  const frames: CapturedFrame[] = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer((clientSocket) => {
    sockets.add(clientSocket);
    const upstream = net.createConnection({ host: "127.0.0.1", port: targetPort });
    sockets.add(upstream);

    let startupDone = false;
    let buffer = Buffer.alloc(0);

    clientSocket.on("data", (chunk) => {
      upstream.write(chunk);
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length > 0) {
        if (!startupDone) {
          if (buffer.length < 8) break;
          const length = buffer.readInt32BE(0);
          if (buffer.length < length) break;
          const code = buffer.readInt32BE(4);
          buffer = buffer.subarray(length);
          // SSLRequest (80877103) is followed by another StartupMessage; protocol 3.0 (196608) completes startup.
          if (code === 196608) startupDone = true;
          continue;
        }

        if (buffer.length < 5) break;
        const type = String.fromCharCode(buffer[0]!);
        const length = buffer.readInt32BE(1);
        const totalLength = 1 + length;
        if (buffer.length < totalLength) break;

        const payload = buffer.subarray(5, totalLength);
        buffer = buffer.subarray(totalLength);

        if (type === "Q") {
          const nul = payload.indexOf(0);
          const sql = (nul === -1 ? payload : payload.subarray(0, nul)).toString("utf8");
          frames.push({ type, sql });
        } else if (type === "P") {
          const firstNul = payload.indexOf(0);
          if (firstNul !== -1) {
            const secondNul = payload.indexOf(0, firstNul + 1);
            const sql = (secondNul === -1 ? payload.subarray(firstNul + 1) : payload.subarray(firstNul + 1, secondNul)).toString("utf8");
            frames.push({ type, sql });
          }
        }
      }
    });

    upstream.on("data", (chunk) => clientSocket.write(chunk));
    clientSocket.on("error", () => upstream.destroy());
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("close", () => {
      sockets.delete(clientSocket);
      upstream.end();
    });
    upstream.on("close", () => {
      sockets.delete(upstream);
      clientSocket.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;

  return {
    port: address.port,
    frames,
    clear: () => { frames.length = 0; },
    stop: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("validateReadOnlySql", () => {
  it("accepts single read-only SELECT, WITH, TABLE, and VALUES statements", () => {
    expect(validateReadOnlySql("SELECT 1")).toEqual({ ok: true, sql: "SELECT 1" });
    expect(validateReadOnlySql("  select * from users;  ")).toEqual({ ok: true, sql: "select * from users" });
    expect(validateReadOnlySql("SELECT 1;; -- trailing comment")).toEqual({ ok: true, sql: "SELECT 1" });
    expect(validateReadOnlySql("/* leading */ WITH cte AS (SELECT 1 AS a) SELECT * FROM cte;")).toEqual({
      ok: true,
      sql: "/* leading */ WITH cte AS (SELECT 1 AS a) SELECT * FROM cte",
    });
    expect(validateReadOnlySql("TABLE users;")).toEqual({ ok: true, sql: "TABLE users" });
    expect(validateReadOnlySql("VALUES (1, 'a'), (2, 'b')")).toEqual({ ok: true, sql: "VALUES (1, 'a'), (2, 'b')" });
  });

  it("preserves semicolons and keywords inside string literals and quoted identifiers", () => {
    expect(validateReadOnlySql("SELECT 'a;b' AS s, 'COMMIT; DROP TABLE x;' AS msg")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT 'it''s; ok' AS s")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT E'it\\'; COMMIT;' AS s")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT $$a;b; BEGIN READ WRITE;$$ AS s")).toMatchObject({ ok: true });
    expect(validateReadOnlySql("SELECT $tag$a;b; COMMIT;$tag$ AS s")).toMatchObject({ ok: true });
    expect(validateReadOnlySql('SELECT "col;name", "delete", "commit" FROM "set"')).toMatchObject({ ok: true });
  });

  it("rejects embedded semicolons and transaction escape payloads", () => {
    const exploit = "SELECT 1) __preview; COMMIT; BEGIN READ WRITE; SELECT current_setting('transaction_read_only') AS marker_read_only_off; --";
    expect(validateReadOnlySql(exploit)).toMatchObject({ ok: false });
    expect(validateReadOnlySql("SELECT 1; SELECT 2")).toMatchObject({ ok: false });
    expect(validateReadOnlySql("; SELECT 1")).toMatchObject({ ok: false });
    expect(validateReadOnlySql("SELECT 1; /* comment */ SELECT 2")).toMatchObject({ ok: false });
  });

  it("rejects write, DDL, procedural, session, and transaction keywords", () => {
    const blocked = [
      "COMMIT",
      "ROLLBACK",
      "BEGIN READ WRITE",
      "START TRANSACTION READ WRITE",
      "SET default_transaction_read_only = off",
      "RESET ALL",
      "CREATE TABLE pwned (id int)",
      "DO $$ BEGIN PERFORM 1; END $$",
      "EXECUTE evil_stmt",
      "PREPARE evil_stmt AS SELECT 1",
      "DEALLOCATE ALL",
      "LOCK TABLE users IN ACCESS EXCLUSIVE MODE",
      "LISTEN chan",
      "NOTIFY chan, 'msg'",
      "COPY users TO STDOUT",
      "CALL my_proc()",
      "DROP TABLE users",
      "TRUNCATE users",
      "DELETE FROM users",
      "INSERT INTO users VALUES (1)",
      "UPDATE users SET name = 'x'",
      "ALTER TABLE users ADD COLUMN x int",
      "GRANT ALL ON users TO public",
      "REVOKE ALL ON users FROM public",
      "WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d",
      "SELECT 1 UNION ALL SELECT 2 FOR UPDATE",
    ];
    for (const sql of blocked) {
      expect(validateReadOnlySql(sql), `expected ${sql} to be rejected`).toMatchObject({ ok: false });
    }
  });

  it("rejects ANALYZE forms for explain_query", () => {
    expect(validateReadOnlySql("ANALYZE SELECT 1", { forExplain: true })).toMatchObject({ ok: false });
    expect(validateReadOnlySql("(ANALYZE) SELECT 1", { forExplain: true })).toMatchObject({ ok: false });
    expect(validateReadOnlySql("(ANALYSE, BUFFERS) SELECT 1", { forExplain: true })).toMatchObject({ ok: false });
    expect(validateReadOnlySql("EXPLAIN ANALYZE SELECT 1", { forExplain: true })).toMatchObject({ ok: false });
    expect(validateReadOnlySql("SELECT 1", { forExplain: true })).toEqual({ ok: true, sql: "SELECT 1" });
  });

  it("rejects unclosed quotes, unclosed or nested block comments, and unbalanced parentheses", () => {
    const malformed = [
      "SELECT 'unclosed",
      "SELECT E'unclosed\\'",
      'SELECT "unclosed FROM t',
      "SELECT $$unclosed",
      "SELECT $tag$unclosed$other$",
      "SELECT 1 /* unclosed",
      "/* outer /* inner */ outer */ SELECT 1",
      "SELECT 1) __preview",
      "SELECT (1",
      "   ",
      "/* only comment */",
    ];
    for (const sql of malformed) {
      expect(validateReadOnlySql(sql), `expected ${sql} to be rejected`).toMatchObject({ ok: false });
    }
  });

  it("configures poolConfigFromEnv with default_transaction_read_only=on", () => {
    expect(poolConfigFromEnv().options).toBe("-c default_transaction_read_only=on");
  });
});

describe("PostgreSQL MCP server single-statement and Extended Query wire enforcement", () => {
  const db = new PGlite();
  const serverSocket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
  let proxy: Awaited<ReturnType<typeof startWireSnifferProxy>>;
  let mcpClient: Client;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    await serverSocket.start();
    const pgPort = Number(serverSocket.getServerConn().split(":")[1]);
    await db.exec("CREATE TABLE sec_items (id INT PRIMARY KEY, label TEXT); INSERT INTO sec_items VALUES (1, 'a;b'), (2, 'c;d');");

    proxy = await startWireSnifferProxy(pgPort);
    const pool = new pg.Pool({ host: "127.0.0.1", port: proxy.port, user: "postgres", database: "postgres", connectionTimeoutMillis: 5000 });
    await pool.query("SELECT 1");

    const { server, close } = await createPgReferenceServer({ pool });
    closeServer = close;
    mcpClient = new Client({ name: "mcp-pg-security-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
  }, 30_000);

  afterAll(async () => {
    await mcpClient.close();
    await closeServer();
    await proxy.stop();
    await serverSocket.stop();
    await db.close();
  });

  it("rejects multi-statement transaction escape payload across all three query tools without sending any PG frames", async () => {
    const payload = "SELECT 1) __preview; COMMIT; BEGIN READ WRITE; SELECT current_setting('transaction_read_only') AS marker_read_only_off; --";

    for (const call of [
      { name: "execute_query_preview", arguments: { sql: payload, limit: 5 } },
      { name: "explain_query", arguments: { sql: payload } },
      { name: "execute_query_export", arguments: { sql: payload, maxRows: 5 } },
    ] as const) {
      proxy.clear();
      const res = await mcpClient.callTool({ name: call.name, arguments: call.arguments });
      const parsed = JSON.parse((res.content as any)[0].text);
      expect(parsed.error?.code, `${call.name} should return FORBIDDEN_SQL`).toBe("FORBIDDEN_SQL");
      expect(proxy.frames, `${call.name} should not transmit rejected SQL to PostgreSQL`).toEqual([]);
    }
  });

  it("rejects EXPLAIN ANALYZE injection attempts in explain_query", async () => {
    for (const sql of ["ANALYZE SELECT * FROM sec_items", "(ANALYZE) SELECT * FROM sec_items", "EXPLAIN ANALYZE SELECT * FROM sec_items"]) {
      proxy.clear();
      const res = await mcpClient.callTool({ name: "explain_query", arguments: { sql } });
      expect(JSON.parse((res.content as any)[0].text).error?.code).toBe("FORBIDDEN_SQL");
      expect(proxy.frames).toEqual([]);
    }
  });

  it("executes valid SELECT/WITH queries (including semicolons inside string literals) using Extended Query ('P') frames", async () => {
    const sqlWithLiteralSemicolon = "WITH filtered AS (SELECT id, label FROM sec_items WHERE label = 'a;b') SELECT id, label, $$x;y$$ AS tag FROM filtered;";

    // execute_query_preview
    proxy.clear();
    const previewRes = await mcpClient.callTool({ name: "execute_query_preview", arguments: { sql: sqlWithLiteralSemicolon, limit: 5 } });
    const preview = JSON.parse((previewRes.content as any)[0].text);
    expect(preview.error).toBeUndefined();
    expect(preview.rows).toEqual([{ id: 1, label: "a;b", tag: "x;y" }]);
    expect(proxy.frames.some((f) => f.type === "P" && f.sql.includes("__preview"))).toBe(true);
    expect(proxy.frames.some((f) => f.type === "Q" && f.sql.includes("__preview"))).toBe(false);

    // explain_query
    proxy.clear();
    const explainRes = await mcpClient.callTool({ name: "explain_query", arguments: { sql: sqlWithLiteralSemicolon } });
    const explain = JSON.parse((explainRes.content as any)[0].text);
    expect(explain.error).toBeUndefined();
    expect(explain.rows.length).toBeGreaterThan(0);
    expect(proxy.frames.some((f) => f.type === "P" && f.sql.startsWith("EXPLAIN "))).toBe(true);
    expect(proxy.frames.some((f) => f.type === "Q" && f.sql.startsWith("EXPLAIN "))).toBe(false);

    // execute_query_export
    proxy.clear();
    const exportRes = await mcpClient.callTool({ name: "execute_query_export", arguments: { sql: sqlWithLiteralSemicolon, maxRows: 5 } });
    const exported = JSON.parse((exportRes.content as any)[0].text);
    expect(exported.error).toBeUndefined();
    expect(exported.rows).toEqual([{ id: 1, label: "a;b", tag: "x;y" }]);
    expect(proxy.frames.some((f) => f.type === "P" && f.sql.includes("__result"))).toBe(true);
    expect(proxy.frames.some((f) => f.type === "Q" && f.sql.includes("__result"))).toBe(false);
  });
});
