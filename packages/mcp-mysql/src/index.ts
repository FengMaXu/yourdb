import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import mysql from "mysql2/promise";
import * as mysqlCallback from "mysql2";
import type { Pool } from "mysql2/promise";

export const DATABASE_MCP_CONTRACT_VERSION = 1;
const DEFAULT_PREVIEW_LIMIT = 20;
const MAX_PREVIEW_LIMIT = 10_000;

/**
 * Connections each pool may open. A query waiting for a connection still
 * spends its time budget, so a pool must hold as many connections as the host
 * runs queries at once: the Runtime caps child explorations at 12, and the
 * parent and result queries come on top. MySQL's max_connections is shared by
 * every client of the server, so these stay well under its default of 151.
 */
export const DEFAULT_PREVIEW_CONNECTIONS = 16;
export const DEFAULT_RESULT_CONNECTIONS = 8;

export interface MysqlReferenceServerOptions {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  /** Connections for previews (explorations); defaults to DEFAULT_PREVIEW_CONNECTIONS. */
  previewConnections?: number;
  /** Connections for result queries, EXPLAIN and schema; defaults to DEFAULT_RESULT_CONNECTIONS. */
  resultConnections?: number;
}

function positiveInteger(value: string | undefined): number | undefined {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Credentials come from the environment or an explicitly provided config owned by the MCP Server process. */
export function credentialsFromEnv(): MysqlReferenceServerOptions {
  return {
    host: process.env.DATA_AGENT_MYSQL_HOST ?? "127.0.0.1",
    port: Number(process.env.DATA_AGENT_MYSQL_PORT ?? 3306),
    user: process.env.DATA_AGENT_MYSQL_USER ?? "root",
    password: process.env.DATA_AGENT_MYSQL_PASSWORD,
    database: process.env.DATA_AGENT_MYSQL_DATABASE,
    previewConnections: positiveInteger(process.env.DATA_AGENT_MYSQL_PREVIEW_CONNECTIONS),
    resultConnections: positiveInteger(process.env.DATA_AGENT_MYSQL_RESULT_CONNECTIONS),
  };
}

/**
 * The statement's own time limit, enforced by MySQL: when it passes, MySQL
 * stops the statement and reports ER_QUERY_TIMEOUT. A limit kept only by the
 * client would leave the statement running after the client gave up.
 */
function timed(statement: string, timeoutMs: number | undefined): string {
  return timeoutMs ? statement.replace(/^SELECT /, `SELECT /*+ MAX_EXECUTION_TIME(${Math.max(1, Math.floor(timeoutMs))}) */ `) : statement;
}

/** ER_QUERY_TIMEOUT: the statement ran past MAX_EXECUTION_TIME and MySQL stopped it. */
function isStatementTimeout(error: unknown): boolean {
  return (error as { errno?: number } | undefined)?.errno === 3024;
}

const timeoutPayload = (timeoutMs: number | undefined) => ({ error: { code: "QUERY_TIMEOUT", message: `statement stopped by MySQL after ${timeoutMs ?? 0} ms (MAX_EXECUTION_TIME)` } });

/**
 * A readable cause for any failure. A refused connection reaches us as an
 * AggregateError (one attempt per address) whose own message is empty, which
 * would leave the Agent with a bare QUERY_FAILED and nothing to act on.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.message) return error.message;
  if (error instanceof AggregateError && error.errors.length > 0) return [...new Set(error.errors.map(describeError))].join("; ");
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code ? code : error.name;
}

function redact(sql: string): string {
  return sql.replace(/'[^']*'/g, "'<REDACTED>'").slice(0, 200);
}

export type ReadOnlySqlMode = "preview" | "export" | "explain";

export type ReadOnlySqlValidationResult =
  | { ok: true; sql: string; isIntrospection: boolean }
  | { ok: false };

type SqlToken =
  | { kind: "word"; value: string }
  | { kind: "string" }
  | { kind: "identifier" }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "semicolon" }
  | { kind: "other" };

const ALLOWED_LEADING_KEYWORDS: Record<ReadOnlySqlMode, ReadonlySet<string>> = {
  preview: new Set(["SELECT", "WITH", "SHOW", "DESCRIBE", "DESC"]),
  export: new Set(["SELECT", "WITH"]),
  explain: new Set(["SELECT", "WITH"]),
};

const INTROSPECTION_KEYWORDS = new Set(["SHOW", "DESCRIBE", "DESC"]);

const FORBIDDEN_KEYWORDS = new Set([
  "DROP",
  "TRUNCATE",
  "DELETE",
  "INSERT",
  "UPDATE",
  "ALTER",
  "GRANT",
  "REVOKE",
  "CALL",
  "REPLACE",
  "LOAD_FILE",
  "LOAD",
  "INTO",
  "OUTFILE",
  "DUMPFILE",
  "ANALYZE",
  "SET",
  "CREATE",
]);

const FORBIDDEN_SEQUENCES: ReadonlyArray<readonly string[]> = [
  ["FOR", "UPDATE"],
  ["FOR", "SHARE"],
  ["LOCK", "IN", "SHARE", "MODE"],
];

function isAsciiWhitespaceOrControl(ch: string | undefined): boolean {
  if (ch === undefined) return true;
  return ch.charCodeAt(0) <= 0x20;
}

function isWordStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isWordPart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isWordStart(ch) || (code >= 48 && code <= 57);
}

/**
 * Tokenizes MySQL SQL while stripping comments and isolating string literals
 * and backtick identifiers. Returns null if the input contains unterminated
 * literals/comments or MySQL executable conditional comments (`/*! ... *\/`).
 */
function tokenizeMysql(sql: string): SqlToken[] | null {
  const tokens: SqlToken[] = [];
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i]!;

    // Whitespace
    if (isAsciiWhitespaceOrControl(ch)) {
      i += 1;
      continue;
    }

    // Hash line comment: # ... \n
    if (ch === "#") {
      while (i < n && sql[i] !== "\n") i += 1;
      continue;
    }

    // Dash line comment: -- followed by whitespace, control char, or EOF
    if (ch === "-" && sql[i + 1] === "-" && isAsciiWhitespaceOrControl(sql[i + 2])) {
      i += 2;
      while (i < n && sql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment: /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      // Reject MySQL executable conditional comments (/*! ... */)
      if (sql[i + 2] === "!") return null;
      const closeIdx = sql.indexOf("*/", i + 2);
      if (closeIdx === -1) return null;
      i = closeIdx + 2;
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === "\"") {
      const quote = ch;
      i += 1;
      let closed = false;
      while (i < n) {
        const cur = sql[i]!;
        if (cur === "\\") {
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: "string" });
      continue;
    }

    // Backtick-quoted identifier
    if (ch === "`") {
      i += 1;
      let closed = false;
      while (i < n) {
        if (sql[i] === "`") {
          if (sql[i + 1] === "`") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: "identifier" });
      continue;
    }

    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ";") {
      tokens.push({ kind: "semicolon" });
      i += 1;
      continue;
    }

    if (isWordStart(ch)) {
      const start = i;
      i += 1;
      while (i < n && isWordPart(sql[i]!)) i += 1;
      tokens.push({ kind: "word", value: sql.slice(start, i).toUpperCase() });
      continue;
    }

    // Numbers or punctuation
    if (ch >= "0" && ch <= "9") {
      i += 1;
      while (i < n && isWordPart(sql[i]!)) i += 1;
      tokens.push({ kind: "other" });
      continue;
    }

    tokens.push({ kind: "other" });
    i += 1;
  }

  return tokens;
}

function isAllowedContextualKeyword(tokens: readonly SqlToken[], index: number): boolean {
  const token = tokens[index]!;
  if (token.kind !== "word") return false;
  const first = tokens[0]!;
  const prev = index > 0 ? tokens[index - 1] : undefined;
  const next = index + 1 < tokens.length ? tokens[index + 1] : undefined;

  // Read-only metadata inspection: `SHOW CREATE TABLE/VIEW/DATABASE/...`
  if (token.value === "CREATE") {
    return index === 1 && first.kind === "word" && first.value === "SHOW";
  }
  // Read-only charset expressions and metadata: `CAST(... AS CHAR CHARACTER SET utf8mb4)`, `SHOW CHARACTER SET`
  if (token.value === "SET") {
    return prev?.kind === "word" && prev.value === "CHARACTER";
  }
  // Read-only string function call: `REPLACE(str, from_str, to_str)`
  if (token.value === "REPLACE") {
    return index > 0 && next?.kind === "lparen";
  }
  return false;
}

/**
 * Validates that `sql` is a single read-only MySQL statement permitted for `mode`.
 */
export function validateReadOnlySql(sql: string, mode: ReadOnlySqlMode): ReadOnlySqlValidationResult {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!trimmed) return { ok: false };

  const tokens = tokenizeMysql(trimmed);
  if (!tokens || tokens.length === 0) return { ok: false };

  const first = tokens[0]!;
  if (first.kind !== "word" || !ALLOWED_LEADING_KEYWORDS[mode].has(first.value)) {
    return { ok: false };
  }

  let parenDepth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind === "semicolon") return { ok: false };
    if (token.kind === "lparen") {
      parenDepth += 1;
      continue;
    }
    if (token.kind === "rparen") {
      parenDepth -= 1;
      if (parenDepth < 0) return { ok: false };
      continue;
    }
    if (token.kind === "word") {
      if (FORBIDDEN_KEYWORDS.has(token.value) && !isAllowedContextualKeyword(tokens, i)) {
        return { ok: false };
      }
      for (const sequence of FORBIDDEN_SEQUENCES) {
        if (token.value === sequence[0] && i + sequence.length <= tokens.length) {
          let matched = true;
          for (let j = 1; j < sequence.length; j += 1) {
            const next = tokens[i + j]!;
            if (next.kind !== "word" || next.value !== sequence[j]) {
              matched = false;
              break;
            }
          }
          if (matched) return { ok: false };
        }
      }
    }
  }

  if (parenDepth !== 0) return { ok: false };

  return {
    ok: true,
    sql: trimmed,
    isIntrospection: INTROSPECTION_KEYWORDS.has(first.value),
  };
}

export async function createMysqlReferenceServer(options: MysqlReferenceServerOptions) {
  // dateStrings: DATE, DATETIME and TIMESTAMP arrive as the text MySQL sends. Parsed into a Date they
  // would sit at local midnight and serialise as UTC, so on a UTC+8 host DATE '2025-12-01' became
  // "2025-11-30T16:00:00.000Z". TIMESTAMP text is in the session time zone.
  const pool: Pool = mysql.createPool({
    host: options.host, port: options.port, user: options.user, password: options.password,
    database: options.database, connectionLimit: options.resultConnections ?? DEFAULT_RESULT_CONNECTIONS, enableKeepAlive: true, dateStrings: true,
  });
  // Promise queries buffer their complete result. Introspection uses a callback
  // pool so the response path can stop reading after the bounded preview.
  const introspectionPool = mysqlCallback.createPool({
    host: options.host, port: options.port, user: options.user, password: options.password,
    database: options.database, connectionLimit: options.previewConnections ?? DEFAULT_PREVIEW_CONNECTIONS, enableKeepAlive: true, dateStrings: true,
  });
  /** Stops a statement on the server; a closed client stream alone leaves it running. */
  const killStatement = (threadId: number | undefined): void => {
    if (threadId === undefined) return;
    pool.query(`KILL QUERY ${Math.floor(threadId)}`).catch(() => undefined);
  };

  /**
   * Runs one statement on a dedicated connection inside a read-only transaction.
   * Ensures ROLLBACK runs on error or cancellation so pooled connections are
   * never returned with an open transaction.
   */
  async function runReadOnly(statement: string, signal?: AbortSignal) {
    if (signal?.aborted) throw new Error("QUERY_CANCELLED");
    const connection = await pool.getConnection();
    let inTransaction = false;
    let killed = false;
    let rollbackFailed = false;
    const onAbort = () => {
      killed = true;
      killStatement(connection.threadId ?? undefined);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (signal?.aborted) throw new Error("QUERY_CANCELLED");
      await connection.query("START TRANSACTION READ ONLY");
      inTransaction = true;
      const result = await connection.query(statement);
      await connection.query("COMMIT");
      inTransaction = false;
      return result;
    } catch (error) {
      if (inTransaction) {
        await connection.query("ROLLBACK").catch(() => { rollbackFailed = true; });
        inTransaction = false;
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (killed || rollbackFailed) {
        connection.destroy();
      } else {
        connection.release();
      }
    }
  }

  const server = new McpServer({ name: "data-agent-mysql-reference", version: "1.0.0" });

  server.tool(
    "execute_query_preview",
    "Run a read-only MySQL query and return a bounded preview",
    {
      sql: z.string().min(1),
      limit: z.number().int().positive().max(MAX_PREVIEW_LIMIT).optional(),
      maxBytes: z.number().int().positive().max(64 * 1024).optional(),
      /** Statement time limit in ms, enforced by MySQL. */
      timeoutMs: z.number().int().positive().optional(),
    },
    async ({ sql, limit, maxBytes, timeoutMs }, extra) => {
      const validated = validateReadOnlySql(sql, "preview");
      if (!validated.ok) {
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      }
      const effectiveLimit = Math.min(limit ?? DEFAULT_PREVIEW_LIMIT, MAX_PREVIEW_LIMIT);
      // MySQL does not allow SHOW/DESCRIBE statements inside a derived table.
      // Stream these read-only introspection statements directly so a large SHOW
      // result is never buffered in full by the promise client.
      try {
        const result = validated.isIntrospection
          ? await readIntrospectionPreview(validated.sql, effectiveLimit, maxBytes, extra.signal)
          : await readQueryPreview(validated.sql, effectiveLimit, maxBytes, extra.signal, timeoutMs);
        return { content: [{ type: "text", text: JSON.stringify({ rows: result.rows, columns: result.columns, totalRows: result.totalRows, truncated: result.truncated, serverLimit: MAX_PREVIEW_LIMIT, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        if (isStatementTimeout(error)) return { content: [{ type: "text", text: JSON.stringify(timeoutPayload(timeoutMs)) }] };
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "QUERY_FAILED", message: redact(`${describeError(error)} in ${redact(validated.sql)}`).slice(0, 500) } }) }] };
      }
    },
  );

  server.tool(
    "explain_query",
    "Compile a read-only MySQL query and return its EXPLAIN plan",
    { sql: z.string().min(1) },
    async ({ sql }, extra) => {
      const validated = validateReadOnlySql(sql, "explain");
      if (!validated.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      try {
        const [rows, fields] = await runReadOnly(`EXPLAIN ${validated.sql}`, extra.signal);
        const values = rows as Record<string, unknown>[];
        const columns = (fields as Array<{ name: string }> | undefined)?.map((field) => field.name) ?? (values.length > 0 ? Object.keys(values[0]) : []);
        return { content: [{ type: "text", text: JSON.stringify({ columns, rows: values, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPLAIN_FAILED", message: redact(describeError(error)).slice(0, 300) } }) }] };
      }
    },
  );

  /**
   * Streams a bounded preview on its own connection inside START TRANSACTION READ ONLY.
   * Once the preview has its rows, or the caller cancels, the statement is stopped on
   * the server, so an abandoned or oversized query does not keep the connection and
   * the server busy.
   */
  function readStreamingPreview(statement: string, limit: number, maxBytes?: number, signal?: AbortSignal): Promise<{ rows: any[]; columns: string[]; totalRows: number; truncated: boolean }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("QUERY_CANCELLED"));
        return;
      }
      introspectionPool.getConnection((connectionError, connection) => {
        if (connectionError) {
          reject(connectionError);
          return;
        }
        // Cancelled while waiting for a connection: nobody wants the result, so the statement never starts.
        if (signal?.aborted) {
          connection.release();
          reject(new Error("QUERY_CANCELLED"));
          return;
        }
        connection.query("START TRANSACTION READ ONLY", (txError) => {
          if (txError) {
            connection.release();
            reject(txError);
            return;
          }
          if (signal?.aborted) {
            connection.query("ROLLBACK", (rbError) => {
              if (rbError) connection.destroy();
              else connection.release();
            });
            reject(new Error("QUERY_CANCELLED"));
            return;
          }

          const rows: any[] = [];
          let settled = false;
          let columns: string[] = [];
          let ending = false;
          let failedOrStopped = false;
          let killed = false;

          const endTransactionAndRelease = (rollback: boolean, done?: () => void) => {
            if (ending) {
              done?.();
              return;
            }
            ending = true;
            const finishSql = rollback || failedOrStopped ? "ROLLBACK" : "COMMIT";
            connection.query(finishSql, (endError) => {
              if (endError || killed) {
                connection.destroy();
              } else {
                connection.release();
              }
              done?.();
            });
          };

          const query = connection.query(statement) as any;
          query.on("fields", (fields: Array<{ name: string }>) => { columns = fields.map((field) => field.name); });
          const queryStream = query.stream({ highWaterMark: 1 });
          const stop = () => {
            failedOrStopped = true;
            killed = true;
            killStatement(connection.threadId ?? undefined);
            queryStream.destroy();
          };
          let onAbort = () => undefined;
          const finish = (result: { rows: any[]; columns: string[]; totalRows: number; truncated: boolean }) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            if (result.truncated) {
              stop();
              resolve(result);
              return;
            }
            endTransactionAndRelease(false, () => resolve(result));
          };
          onAbort = () => {
            if (settled) return;
            settled = true;
            stop();
            reject(new Error("QUERY_CANCELLED"));
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          queryStream.on("data", (row: any) => {
            if (settled) return;
            const candidate = [...rows, row];
            const overRows = candidate.length > limit;
            const overBytes = maxBytes !== undefined && Buffer.byteLength(JSON.stringify({ rows: candidate, columns }), "utf8") > maxBytes;
            if (overRows || overBytes) {
              finish({ rows, columns, totalRows: rows.length + 1, truncated: true });
              return;
            }
            rows.push(row);
          });
          // Once MySQL has ended an aborted or truncated statement, roll back and release/destroy the connection.
          query.on("end", () => { if (settled) endTransactionAndRelease(failedOrStopped); });
          query.on("error", () => { if (settled) endTransactionAndRelease(true); });
          queryStream.on("end", () => finish({ rows, columns, totalRows: rows.length, truncated: false }));
          queryStream.on("error", (error: Error) => {
            if (!settled) {
              settled = true;
              failedOrStopped = true;
              signal?.removeEventListener("abort", onAbort);
              endTransactionAndRelease(true, () => reject(error));
            }
          });
        });
      });
    });
  }

  function readQueryPreview(sql: string, limit: number, maxBytes?: number, signal?: AbortSignal, timeoutMs?: number): Promise<{ rows: any[]; columns: string[]; totalRows: number; truncated: boolean }> {
    return readStreamingPreview(timed(`SELECT * FROM (${sql}\n) __preview`, timeoutMs), limit, maxBytes, signal);
  }

  function readIntrospectionPreview(sql: string, limit: number, maxBytes?: number, signal?: AbortSignal): Promise<{ rows: any[]; columns: string[]; totalRows: number; truncated: boolean }> {
    return readStreamingPreview(sql, limit, maxBytes, signal);
  }

  server.tool(
    "execute_query_export",
    "Run one complete bounded read-only MySQL result query",
    {
      sql: z.string().min(1),
      maxRows: z.number().int().positive().max(100000).optional(),
      /** Statement time limit in ms, enforced by MySQL. */
      timeoutMs: z.number().int().positive().optional(),
    },
    async ({ sql, maxRows: requestedMaxRows, timeoutMs }, extra) => {
      const validated = validateReadOnlySql(sql, "export");
      if (!validated.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      const rowLimit = Math.min(requestedMaxRows ?? 100000, 100000);
      try {
        // One database statement produces the complete sealed Candidate input.
        const [rows, fields] = await runReadOnly(timed(`SELECT * FROM (${validated.sql}\n) __result LIMIT ${rowLimit + 1}`, timeoutMs), extra.signal);
        const list = rows as Record<string, unknown>[];
        if (list.length > rowLimit) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPORT_ROW_LIMIT_EXCEEDED", rowLimit } }) }] };
        const columns = (fields as Array<{ name: string }> | undefined)?.map((field) => field.name) ?? (list.length > 0 ? Object.keys(list[0]) : []);
        return { content: [{ type: "text", text: JSON.stringify({ rows: list, columns, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        if (isStatementTimeout(error)) return { content: [{ type: "text", text: JSON.stringify(timeoutPayload(timeoutMs)) }] };
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "QUERY_FAILED", message: redact(`${describeError(error)} in ${redact(validated.sql)}`).slice(0, 500) } }) }] };
      }
    },
  );

  server.tool(
    "get_schema",
    "List tables and columns of the MySQL database",
    {},
    async () => {
      try {
        return await readSchema();
      } catch (error) {
        // Thrown as is, an empty message reaches the client as an empty response.
        throw new Error(`SCHEMA_FAILED: ${describeError(error)}`);
      }
    },
  );
  async function readSchema() {
    const [tables] = await pool.query("SELECT table_name AS `table` FROM information_schema.tables WHERE table_schema = DATABASE()");
    const tableRows = tables as Array<{ table: string }>;
    if (tableRows.length === 0) {
      return { content: [{ type: "text" as const, text: JSON.stringify({ schema: [], contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
    }

    const [columns] = await pool.query(
      "SELECT table_name AS `table`, column_name AS name, data_type AS dataType FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position",
    );
    const [constraints] = await pool.query(
      "SELECT tc.table_name AS `table`, tc.constraint_name AS constraintName, tc.constraint_type AS constraintType, kcu.column_name AS columnName, kcu.referenced_table_name AS referencedTable, kcu.referenced_column_name AS referencedColumn, kcu.ordinal_position AS ordinalPosition FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_schema = kcu.constraint_schema AND tc.table_name = kcu.table_name AND tc.constraint_name = kcu.constraint_name WHERE tc.table_schema = DATABASE() ORDER BY tc.table_name, kcu.constraint_name, kcu.ordinal_position",
    );

    const columnsByTable = new Map<string, Array<{ name: string; dataType: string }>>();
    for (const row of columns as Array<{ table: string; name: string; dataType: string }>) {
      let list = columnsByTable.get(row.table);
      if (!list) {
        list = [];
        columnsByTable.set(row.table, list);
      }
      list.push({ name: row.name, dataType: row.dataType });
    }

    type ConstraintRow = { table: string; constraintName?: string; constraintType?: string; columnName?: string; referencedTable?: string; referencedColumn?: string };
    const constraintsByTable = new Map<string, ConstraintRow[]>();
    for (const row of constraints as ConstraintRow[]) {
      let list = constraintsByTable.get(row.table);
      if (!list) {
        list = [];
        constraintsByTable.set(row.table, list);
      }
      list.push(row);
    }

    const schema = [];
    for (const t of tableRows) {
      const rows = constraintsByTable.get(t.table) ?? [];
      const primaryKey = rows.filter((row) => row.constraintType === "PRIMARY KEY" && row.columnName).map((row) => row.columnName);
      const uniqueGroups = new Map<string, string[]>();
      for (const row of rows) if (row.constraintType === "UNIQUE" && row.constraintName && row.columnName) uniqueGroups.set(row.constraintName, [...(uniqueGroups.get(row.constraintName) ?? []), row.columnName]);
      const foreignGroups = new Map<string, { columns: string[]; references: { table: string; columns: string[] } }>();
      for (const row of rows) if (row.constraintType === "FOREIGN KEY" && row.constraintName && row.columnName && row.referencedTable && row.referencedColumn) {
        const existing = foreignGroups.get(row.constraintName) ?? { columns: [], references: { table: row.referencedTable, columns: [] } };
        existing.columns.push(row.columnName);
        existing.references.columns.push(row.referencedColumn);
        foreignGroups.set(row.constraintName, existing);
      }
      schema.push({ table: t.table, columns: columnsByTable.get(t.table) ?? [], ...(primaryKey.length ? { primaryKey } : {}), ...(uniqueGroups.size ? { uniqueKeys: [...uniqueGroups.values()] } : {}), ...(foreignGroups.size ? { foreignKeys: [...foreignGroups.values()] } : {}) });
    }
    return { content: [{ type: "text" as const, text: JSON.stringify({ schema, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
  }

  async function close() {
    await pool.end();
    await new Promise<void>((resolve, reject) => {
      introspectionPool.end((error) => error ? reject(error) : resolve());
    });
  }
  return { server, close, contractVersion: DATABASE_MCP_CONTRACT_VERSION };
}

import { z } from "zod";

export async function startMysqlReferenceStdio(options?: MysqlReferenceServerOptions): Promise<void> {
  const { server, close } = await createMysqlReferenceServer(options ?? credentialsFromEnv());
  // The host stops the server by closing stdin; ending the pools closes each
  // session cleanly and lets the process exit instead of waiting to be killed.
  process.stdin.once("end", () => { void close().catch(() => undefined).finally(() => process.exit(0)); });
  await server.connect(new StdioServerTransport());
}
