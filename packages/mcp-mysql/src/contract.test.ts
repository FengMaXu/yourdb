import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import mysql from "mysql2";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMysqlReferenceServer } from "./index.js";

const enabled = process.env.DATA_AGENT_TEST_MYSQL === "1";
const config = {
  host: process.env.DATA_AGENT_MYSQL_HOST ?? "127.0.0.1",
  port: Number(process.env.DATA_AGENT_MYSQL_PORT ?? 13306),
  user: process.env.DATA_AGENT_MYSQL_USER ?? "root",
  password: process.env.DATA_AGENT_MYSQL_PASSWORD,
  database: process.env.DATA_AGENT_MYSQL_DATABASE ?? "data_agent_contract",
};

describe.runIf(enabled)("MySQL Reference MCP Server contract", () => {
  it("previews bounded rows, blocks dangerous SQL, and reports schema", async () => {
    const { server, close } = await createMysqlReferenceServer(config);
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const preview = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SELECT * FROM contract_sales", limit: 1 } });
    const payload = JSON.parse((preview.content as any)[0].text);
    expect(payload.rows).toHaveLength(1);
    expect(payload.truncated).toBe(true);
    expect(payload.contractVersion).toBe(1);

    const exportResult = await client.callTool({ name: "execute_query_export", arguments: { sql: "SELECT * FROM contract_sales ORDER BY id" } });
    const exportPayload = JSON.parse((exportResult.content as any)[0].text);
    expect(exportPayload.rows.length).toBeGreaterThan(1);
    expect(exportPayload.truncated).toBe(false);

    const showTables = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SHOW TABLES" } });
    const showTablesPayload = JSON.parse((showTables.content as any)[0].text);
    expect(showTablesPayload.error).toBeUndefined();
    expect(showTablesPayload.rows.length).toBeLessThanOrEqual(20);
    expect(showTablesPayload.totalRows).toBeLessThanOrEqual(21);
    expect(showTablesPayload.rows.some((row: Record<string, unknown>) => Object.values(row).includes("contract_sales"))).toBe(true);

    const boundedShowTables = await client.callTool({ name: "execute_query_preview", arguments: { sql: "SHOW TABLES", limit: 1 } });
    const boundedShowTablesPayload = JSON.parse((boundedShowTables.content as any)[0].text);
    expect(boundedShowTablesPayload.error).toBeUndefined();
    expect(boundedShowTablesPayload.rows.length).toBeLessThanOrEqual(1);
    expect(boundedShowTablesPayload.totalRows).toBeLessThanOrEqual(2);
    expect(boundedShowTablesPayload.truncated).toBe(boundedShowTablesPayload.totalRows > 1);

    const describe = await client.callTool({ name: "execute_query_preview", arguments: { sql: "DESCRIBE contract_sales" } });
    const describePayload = JSON.parse((describe.content as any)[0].text);
    expect(describePayload.error).toBeUndefined();
    expect(describePayload.rows.some((row: Record<string, unknown>) => row.Field === "id")).toBe(true);

    const desc = await client.callTool({ name: "execute_query_preview", arguments: { sql: "DESC contract_sales" } });
    const descPayload = JSON.parse((desc.content as any)[0].text);
    expect(descPayload.error).toBeUndefined();
    expect(descPayload.rows.some((row: Record<string, unknown>) => row.Field === "amount")).toBe(true);

    const dangerous = await client.callTool({ name: "execute_query_preview", arguments: { sql: "DELETE FROM contract_sales" } });
    expect(JSON.parse((dangerous.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const previewBreakout = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "SELECT 'MYSQL_GUARD_MARKER' AS marker) __preview INTO/**/OUTFILE '/nonexistent/canary_marker.txt' #", limit: 1 },
    });
    expect(JSON.parse((previewBreakout.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const exportDumpfile = await client.callTool({
      name: "execute_query_export",
      arguments: { sql: "SELECT 'MYSQL_GUARD_MARKER' AS marker) __result INTO DUMPFILE '/nonexistent/canary_marker.bin' #", maxRows: 5 },
    });
    expect(JSON.parse((exportDumpfile.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const explainAnalyze = await client.callTool({
      name: "explain_query",
      arguments: { sql: "ANALYZE SELECT 'MYSQL_GUARD_MARKER' AS marker INTO DUMPFILE '/nonexistent/canary_explain.bin'" },
    });
    expect(JSON.parse((explainAnalyze.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const unbalancedParens = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "SELECT * FROM contract_sales)", limit: 1 },
    });
    expect(JSON.parse((unbalancedParens.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const multiStatement = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "SELECT 1; SELECT 2", limit: 1 },
    });
    expect(JSON.parse((multiStatement.content as any)[0].text).error.code).toBe("FORBIDDEN_SQL");

    const withCte = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "WITH cte AS (SELECT id FROM contract_sales) SELECT * FROM cte", limit: 1 },
    });
    expect(JSON.parse((withCte.content as any)[0].text).error).toBeUndefined();

    const showCreate = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "SHOW CREATE TABLE contract_sales" },
    });
    expect(JSON.parse((showCreate.content as any)[0].text).error).toBeUndefined();

    const castCharsetAndReplace = await client.callTool({
      name: "execute_query_preview",
      arguments: { sql: "SELECT REPLACE(CAST(id AS CHAR CHARACTER SET utf8mb4), '1', 'one') AS label FROM contract_sales", limit: 1 },
    });
    expect(JSON.parse((castCharsetAndReplace.content as any)[0].text).error).toBeUndefined();

    const explainSelect = await client.callTool({
      name: "explain_query",
      arguments: { sql: "SELECT * FROM contract_sales" },
    });
    expect(JSON.parse((explainSelect.content as any)[0].text).error).toBeUndefined();

    const schema = await client.callTool({ name: "get_schema", arguments: {} });
    expect(JSON.parse((schema.content as any)[0].text).schema[0].table).toBe("contract_sales");

    await client.close();
    await close();
  });

  // A read-only statement slow enough to outlive the limits below, on any database.
  const SLOW = "SELECT COUNT(*) AS n FROM information_schema.COLUMNS a, information_schema.COLUMNS b, information_schema.COLUMNS c";
  const running = async (client: Client, marker: string) => {
    const result = await client.callTool({ name: "execute_query_preview", arguments: { sql: `SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE COMMAND = 'Query' AND INFO LIKE '%${marker}%' AND INFO NOT LIKE '%PROCESSLIST%'` } });
    return Number(JSON.parse((result.content as any)[0].text).rows[0].n);
  };
  const connected = async () => {
    const { server, close } = await createMysqlReferenceServer(config);
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return { client, close: async () => { await client.close(); await close(); } };
  };

  it("lets MySQL stop a statement at its time limit and says so", async () => {
    const { client, close } = await connected();
    try {
      for (const name of ["execute_query_preview", "execute_query_export"]) {
        const started = Date.now();
        const result = await client.callTool({ name, arguments: { sql: SLOW, timeoutMs: 500 } });
        expect(JSON.parse((result.content as any)[0].text).error?.code).toBe("QUERY_TIMEOUT");
        expect(Date.now() - started).toBeLessThan(10_000);
      }
    } finally {
      await close();
    }
  }, 30_000);

  it("stops a cancelled preview on the server instead of leaving it running", async () => {
    const { client, close } = await connected();
    try {
      const marker = `cancel_${Date.now()}`;
      const controller = new AbortController();
      const call = client.callTool({ name: "execute_query_preview", arguments: { sql: `${SLOW} WHERE '${marker}' = '${marker}'` } }, undefined, { signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await running(client, marker)).toBe(1);
      controller.abort();
      await expect(call).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await running(client, marker)).toBe(0);
    } finally {
      await close();
    }
  }, 30_000);
});

const VAR_STRING = 253;
const UTF8MB4_GENERAL_CI = 45;
function stringColumns(names: string[]) {
  return names.map((name) => ({
    catalog: "def", schema: "", table: "", orgTable: "", name, orgName: name,
    characterSet: UTF8MB4_GENERAL_CI, columnLength: 255, columnType: VAR_STRING, flags: 0, decimals: 0,
  }));
}

function startFakeMysqlServer(onQuery: (sql: string, conn: any) => void): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = (mysql as unknown as { createServer(handler: (conn: any) => void): any }).createServer((conn) => {
      conn.serverHandshake({ protocolVersion: 10, serverVersion: "8.0.36", connectionId: 1, statusFlags: 2, characterSet: 8, capabilityFlags: 0xffffff });
      conn.on("error", () => undefined);
      conn.on("query", (sql: string) => {
        conn.sequenceId = 1;
        onQuery(sql, conn);
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server._server.address() as AddressInfo).port;
      resolve({
        port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

describe("MySQL get_schema batching", () => {
  it("batches multiple tables with composite keys and multi-column foreign keys into 3 queries", async () => {
    const executedQueries: string[] = [];
    const fake = await startFakeMysqlServer((sql, conn) => {
      executedQueries.push(sql);
      if (sql.includes("information_schema.tables")) {
        conn.writeColumns(stringColumns(["table"]));
        for (const table of ["accounts", "orders", "order_items", "notes"]) {
          conn.writeTextRow([table]);
        }
        conn.writeEof();
        return;
      }
      if (sql.includes("information_schema.columns")) {
        conn.writeColumns(stringColumns(["table", "name", "dataType"]));
        const rows = [
          ["accounts", "tenant_id", "int"],
          ["accounts", "account_id", "int"],
          ["accounts", "email", "varchar"],
          ["accounts", "code", "varchar"],
          ["notes", "body", "text"],
          ["order_items", "order_id", "int"],
          ["order_items", "line_no", "int"],
          ["order_items", "sku", "varchar"],
          ["orders", "order_id", "int"],
          ["orders", "tenant_id", "int"],
          ["orders", "account_id", "int"],
          ["orders", "external_ref", "varchar"],
        ];
        for (const row of rows) conn.writeTextRow(row);
        conn.writeEof();
        return;
      }
      if (sql.includes("information_schema.table_constraints")) {
        conn.writeColumns(stringColumns(["table", "constraintName", "constraintType", "columnName", "referencedTable", "referencedColumn", "ordinalPosition"]));
        const rows = [
          ["accounts", "PRIMARY", "PRIMARY KEY", "tenant_id", null, null, "1"],
          ["accounts", "PRIMARY", "PRIMARY KEY", "account_id", null, null, "2"],
          ["accounts", "uq_accounts_email", "UNIQUE", "email", null, null, "1"],
          ["accounts", "uq_accounts_tenant_code", "UNIQUE", "tenant_id", null, null, "1"],
          ["accounts", "uq_accounts_tenant_code", "UNIQUE", "code", null, null, "2"],
          ["order_items", "PRIMARY", "PRIMARY KEY", "order_id", null, null, "1"],
          ["order_items", "PRIMARY", "PRIMARY KEY", "line_no", null, null, "2"],
          ["order_items", "fk_items_order", "FOREIGN KEY", "order_id", "orders", "order_id", "1"],
          ["orders", "PRIMARY", "PRIMARY KEY", "order_id", null, null, "1"],
          ["orders", "fk_orders_account", "FOREIGN KEY", "tenant_id", "accounts", "tenant_id", "1"],
          ["orders", "fk_orders_account", "FOREIGN KEY", "account_id", "accounts", "account_id", "2"],
          ["orders", "uq_orders_ref", "UNIQUE", "external_ref", null, null, "1"],
        ];
        for (const row of rows) conn.writeTextRow(row);
        conn.writeEof();
        return;
      }
      conn.writeError({ code: 1064, message: `Unexpected query: ${sql}` });
    });

    const { server, close } = await createMysqlReferenceServer({ host: "127.0.0.1", port: fake.port, user: "u", password: "p", database: "d" });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const result = await client.callTool({ name: "get_schema", arguments: {} });
      const rawText = (result.content as Array<{ text: string }>)[0]!.text;

      expect(executedQueries).toHaveLength(3);
      expect(executedQueries[0]).toContain("information_schema.tables");
      expect(executedQueries[1]).toContain("information_schema.columns");
      expect(executedQueries[1]).toContain("ORDER BY table_name, ordinal_position");
      expect(executedQueries[2]).toContain("information_schema.table_constraints");
      expect(executedQueries[2]).toContain("ORDER BY tc.table_name, kcu.constraint_name, kcu.ordinal_position");

      expect(JSON.parse(rawText)).toEqual({
        schema: [
          {
            table: "accounts",
            columns: [
              { name: "tenant_id", dataType: "int" },
              { name: "account_id", dataType: "int" },
              { name: "email", dataType: "varchar" },
              { name: "code", dataType: "varchar" },
            ],
            primaryKey: ["tenant_id", "account_id"],
            uniqueKeys: [["email"], ["tenant_id", "code"]],
          },
          {
            table: "orders",
            columns: [
              { name: "order_id", dataType: "int" },
              { name: "tenant_id", dataType: "int" },
              { name: "account_id", dataType: "int" },
              { name: "external_ref", dataType: "varchar" },
            ],
            primaryKey: ["order_id"],
            uniqueKeys: [["external_ref"]],
            foreignKeys: [{ columns: ["tenant_id", "account_id"], references: { table: "accounts", columns: ["tenant_id", "account_id"] } }],
          },
          {
            table: "order_items",
            columns: [
              { name: "order_id", dataType: "int" },
              { name: "line_no", dataType: "int" },
              { name: "sku", dataType: "varchar" },
            ],
            primaryKey: ["order_id", "line_no"],
            foreignKeys: [{ columns: ["order_id"], references: { table: "orders", columns: ["order_id"] } }],
          },
          {
            table: "notes",
            columns: [{ name: "body", dataType: "text" }],
          },
        ],
        contractVersion: 1,
      });
    } finally {
      await client.close();
      await close();
      await fake.close();
    }
  }, 30_000);

  it("returns an empty schema after 1 query when the database has zero tables", async () => {
    const executedQueries: string[] = [];
    const fake = await startFakeMysqlServer((sql, conn) => {
      executedQueries.push(sql);
      conn.writeColumns(stringColumns(["table"]));
      conn.writeEof();
    });

    const { server, close } = await createMysqlReferenceServer({ host: "127.0.0.1", port: fake.port, user: "u", password: "p", database: "d" });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const result = await client.callTool({ name: "get_schema", arguments: {} });
      const payload = JSON.parse((result.content as Array<{ text: string }>)[0]!.text);

      expect(executedQueries).toHaveLength(1);
      expect(payload).toEqual({ schema: [], contractVersion: 1 });
    } finally {
      await client.close();
      await close();
      await fake.close();
    }
  }, 30_000);

  it("reports SCHEMA_FAILED when a batched metadata query fails", async () => {
    const fake = await startFakeMysqlServer((sql, conn) => {
      if (sql.includes("information_schema.tables")) {
        conn.writeColumns(stringColumns(["table"]));
        conn.writeTextRow(["accounts"]);
        conn.writeEof();
        return;
      }
      conn.writeError({ code: 1142, message: "SELECT command denied for columns" });
    });

    const { server, close } = await createMysqlReferenceServer({ host: "127.0.0.1", port: fake.port, user: "u", password: "p", database: "d" });
    const client = new Client({ name: "data-agent-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const result = await client.callTool({ name: "get_schema", arguments: {} }) as { isError?: boolean; content: Array<{ text: string }> };
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/SCHEMA_FAILED: .*SELECT command denied for columns/);
    } finally {
      await client.close();
      await close();
      await fake.close();
    }
  }, 30_000);
});
