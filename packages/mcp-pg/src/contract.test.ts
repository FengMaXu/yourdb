import { describe, expect, it, afterAll, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPgReferenceServer } from "./index.js";

const db = new PGlite();
const serverSocket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });

afterAll(async () => {
  await serverSocket.stop();
  await db.close();
});

describe("PostgreSQL Reference MCP Server contract", () => {
  it("previews bounded rows, blocks dangerous SQL, and reports schema over the PG wire protocol", async () => {
      await serverSocket.start();
    const port = Number(serverSocket.getServerConn().split(":")[1]);
    await db.exec("CREATE TABLE contract_sales (id INT PRIMARY KEY, region TEXT, amount NUMERIC); INSERT INTO contract_sales VALUES (1,'north',10),(2,'south',20);");

    const { Pool, Client: PgClient } = await import("pg");
    const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", database: "postgres", connectionTimeoutMillis: 5000 });
    await pool.query("SELECT 1");

    const { server, close } = await createPgReferenceServer({ pool });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const preview = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT * FROM contract_sales", limit: 1 } });
    const payload = JSON.parse((preview.content as any)[0].text);
    expect(payload.rows).toHaveLength(1);
    expect(payload.truncated).toBe(true);
    expect(payload.contractVersion).toBe(1);
    expect(payload.columns).toEqual(["id", "region", "amount"]);

    // Result and preview statements run on a pooled client inside a read-only transaction.
    const querySpy = vi.spyOn(PgClient.prototype, "query");
    const exportResult = await client.callTool({ name: "execute_query_export", arguments: { sql: "SELECT * FROM contract_sales ORDER BY id" } });
    const exportPayload = JSON.parse((exportResult.content as any)[0].text);
    expect(exportPayload.columns).toEqual(["id", "region", "amount"]);
    expect(exportPayload.rows).toHaveLength(2);
    expect(exportPayload.truncated).toBe(false);
    const queryText = (query: unknown) => (typeof query === "string" ? query : (query as { text?: string }).text ?? "");
    expect(querySpy.mock.calls.filter(([query]) => queryText(query).includes("__result"))).toHaveLength(1);

    const dangerous = await client.callTool({ name: "execute_query_preview", arguments: { sql: "DELETE FROM contract_sales" } });
    expect(JSON.parse((dangerous.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const schema = await client.callTool({ name: "get_schema", arguments: {} });
    const schemaPayload = JSON.parse((schema.content as any)[0].text);
    expect(schemaPayload.schema[0].table).toBe("contract_sales");
    expect(schemaPayload.schema[0].primaryKey).toEqual(["id"]);

    // Calendar values keep the text PostgreSQL sends; a parsed DATE would serialise as the previous day east of UTC.
    const calendarSql = "SELECT DATE '2025-12-01' AS d, TIMESTAMP '2025-12-01 08:30:00' AS ts, TIME '08:30:00' AS t";
    for (const name of ["execute_query_preview", "execute_query_export"]) {
      const calendar = await client.callTool({ name, arguments: { sql: calendarSql } });
      expect(JSON.parse((calendar.content as any)[0].text).rows[0]).toEqual({ d: "2025-12-01", ts: "2025-12-01 08:30:00", t: "08:30:00" });
    }

    // The read-only transaction is enforced by PostgreSQL, past what the keyword filter sees.
    await db.exec("CREATE SEQUENCE contract_seq");
    const write = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT nextval('contract_seq') AS n" } });
    const writePayload = JSON.parse((write.content as any)[0].text);
    expect(writePayload.error.code).toBe("QUERY_FAILED");
    expect(writePayload.error.message).toMatch(/read-only transaction/);

    // The statement time limit reaches PostgreSQL as statement_timeout for that statement only.
    querySpy.mockClear();
    await client.callTool({ name: "execute_query_export", arguments: { sql: "SELECT 1 AS n", timeoutMs: 1234 } });
    expect(querySpy.mock.calls.map(([query]) => queryText(query))).toContain("SET LOCAL statement_timeout = 1234");

    await client.close();
    await close();
  }, 30000);
});

describe("PostgreSQL get_schema batching", () => {
  it("batches 12 tables with composite keys and foreign keys into 3 queries with identical JSON output", async () => {
    const batchDb = new PGlite();
    const batchSocket = new PGLiteSocketServer({ db: batchDb, host: "127.0.0.1", port: 0 });
    await batchSocket.start();
    const port = Number(batchSocket.getServerConn().split(":")[1]);

    await batchDb.exec(`
      CREATE TABLE accounts (
        tenant_id INT NOT NULL,
        account_id INT NOT NULL,
        email TEXT NOT NULL,
        code TEXT NOT NULL,
        display_name TEXT,
        PRIMARY KEY (tenant_id, account_id),
        CONSTRAINT uq_accounts_email UNIQUE (email),
        CONSTRAINT uq_accounts_tenant_code UNIQUE (tenant_id, code)
      );
      CREATE TABLE orders (
        order_id INT PRIMARY KEY,
        tenant_id INT NOT NULL,
        account_id INT NOT NULL,
        external_ref TEXT NOT NULL,
        CONSTRAINT uq_orders_ref UNIQUE (external_ref),
        CONSTRAINT fk_orders_account FOREIGN KEY (tenant_id, account_id) REFERENCES accounts (tenant_id, account_id)
      );
      CREATE TABLE order_items (
        order_id INT NOT NULL,
        line_no INT NOT NULL,
        sku TEXT NOT NULL,
        qty INT NOT NULL,
        PRIMARY KEY (order_id, line_no),
        CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders (order_id)
      );
      CREATE TABLE notes (
        body TEXT,
        created_at TEXT
      );
    `);
    for (let i = 1; i <= 8; i += 1) {
      await batchDb.exec(`CREATE TABLE metric_${String(i).padStart(2, "0")} (id INT PRIMARY KEY, label TEXT, val NUMERIC);`);
    }

    const { Pool } = await import("pg");
    const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", database: "postgres", connectionTimeoutMillis: 5000 });
    await pool.query("SELECT 1");

    // Reference payload from the previous per-table (2N + 1) implementation.
    const refTables = await pool.query("SELECT table_name AS \"table\" FROM information_schema.tables WHERE table_schema='public'");
    const refSchema = [];
    for (const t of refTables.rows as Array<{ table: string }>) {
      const cols = await pool.query("SELECT column_name AS name, data_type AS \"dataType\" FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [t.table]);
      const cons = await pool.query("SELECT tc.constraint_name AS \"constraintName\", tc.constraint_type AS \"constraintType\", kcu.column_name AS \"columnName\", ccu.table_name AS \"referencedTable\", ccu.column_name AS \"referencedColumn\", kcu.ordinal_position AS \"ordinalPosition\" FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_schema=kcu.constraint_schema AND tc.table_schema=kcu.table_schema AND tc.table_name=kcu.table_name AND tc.constraint_name=kcu.constraint_name LEFT JOIN information_schema.constraint_column_usage ccu ON tc.constraint_schema=ccu.constraint_schema AND tc.constraint_name=ccu.constraint_name WHERE tc.constraint_schema='public' AND tc.table_name=$1 ORDER BY kcu.constraint_name, kcu.ordinal_position, ccu.column_name", [t.table]);
      const rows = cons.rows as Array<{ constraintName?: string; constraintType?: string; columnName?: string; referencedTable?: string; referencedColumn?: string }>;
      const primaryKey = rows.filter((row) => row.constraintType === "PRIMARY KEY" && row.columnName).map((row) => row.columnName!);
      const uniqueGroups = new Map<string, string[]>();
      for (const row of rows) if (row.constraintType === "UNIQUE" && row.constraintName && row.columnName) uniqueGroups.set(row.constraintName, [...(uniqueGroups.get(row.constraintName) ?? []), row.columnName]);
      const foreignGroups = new Map<string, { columns: string[]; references: { table: string; columns: string[] } }>();
      for (const row of rows) if (row.constraintType === "FOREIGN KEY" && row.constraintName && row.columnName && row.referencedTable && row.referencedColumn) {
        const existing = foreignGroups.get(row.constraintName) ?? { columns: [], references: { table: row.referencedTable, columns: [] } };
        existing.columns.push(row.columnName);
        existing.references.columns.push(row.referencedColumn);
        foreignGroups.set(row.constraintName, existing);
      }
      refSchema.push({ table: t.table, columns: cols.rows, ...(primaryKey.length ? { primaryKey } : {}), ...(uniqueGroups.size ? { uniqueKeys: [...uniqueGroups.values()] } : {}), ...(foreignGroups.size ? { foreignKeys: [...foreignGroups.values()] } : {}) });
    }
    const expectedJson = JSON.stringify({ schema: refSchema, contractVersion: 1 });

    const { server, close } = await createPgReferenceServer({ pool });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const poolQuerySpy = vi.spyOn(pool, "query");
      const result = await client.callTool({ name: "get_schema", arguments: {} });
      const actualJson = (result.content as Array<{ text: string }>)[0]!.text;

      const infoSchemaQueries = poolQuerySpy.mock.calls
        .map(([query]) => (typeof query === "string" ? query : (query as { text?: string }).text ?? ""))
        .filter((sql) => sql.includes("information_schema."));
      expect(infoSchemaQueries).toHaveLength(3);
      expect(actualJson).toBe(expectedJson);

      const parsed = JSON.parse(actualJson) as { schema: Array<Record<string, unknown>> };
      expect(parsed.schema).toHaveLength(12);
      const notesTable = parsed.schema.find((entry) => entry.table === "notes");
      expect(notesTable).toEqual({
        table: "notes",
        columns: [
          { name: "body", dataType: "text" },
          { name: "created_at", dataType: "text" },
        ],
      });
    } finally {
      await client.close();
      await close();
      await batchSocket.stop();
      await batchDb.close();
    }
  }, 30000);

  it("returns an empty schema after 1 query when public has zero tables", async () => {
    const emptyDb = new PGlite();
    const emptySocket = new PGLiteSocketServer({ db: emptyDb, host: "127.0.0.1", port: 0 });
    await emptySocket.start();
    const port = Number(emptySocket.getServerConn().split(":")[1]);

    const { Pool } = await import("pg");
    const pool = new Pool({ host: "127.0.0.1", port, user: "postgres", database: "postgres", connectionTimeoutMillis: 5000 });
    await pool.query("SELECT 1");

    const { server, close } = await createPgReferenceServer({ pool });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const poolQuerySpy = vi.spyOn(pool, "query");
      const result = await client.callTool({ name: "get_schema", arguments: {} });
      const payload = JSON.parse((result.content as Array<{ text: string }>)[0]!.text);

      expect(poolQuerySpy.mock.calls).toHaveLength(1);
      expect(payload).toEqual({ schema: [], contractVersion: 1 });
    } finally {
      await client.close();
      await close();
      await emptySocket.stop();
      await emptyDb.close();
    }
  }, 30000);
});
