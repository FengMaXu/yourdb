import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import pg, { type Pool, type CustomTypesConfig } from "pg";

export const DATABASE_MCP_CONTRACT_VERSION = 1;
const DEFAULT_PREVIEW_LIMIT = 20;
const MAX_PREVIEW_LIMIT = 10_000;
const MAX_EXPORT_ROWS = 100_000;

export interface PgReferenceServerOptions {
  pool: Pool;
  maxPreviewRows?: number;
}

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

/**
 * DATE, TIME, TIMESTAMP and TIMETZ keep the text PostgreSQL sends. The default
 * parser turns DATE into local midnight, which serialises as the previous day
 * on hosts east of UTC. TIMESTAMPTZ names an instant and keeps its default.
 */
const CALENDAR_OIDS = new Set([1082, 1083, 1114, 1266]);
const calendarTypes: CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => (CALENDAR_OIDS.has(oid) ? (value: string) => value : pg.types.getTypeParser(oid, format as "text"))) as CustomTypesConfig["getTypeParser"],
};

const ALLOWED_START_KEYWORDS = new Set(["SELECT", "WITH", "TABLE", "VALUES"]);

const FORBIDDEN_KEYWORDS = new Set([
  // Existing write / DDL verbs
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
  "COPY",
  // Transaction, session, DDL, and procedural verbs
  "COMMIT",
  "ROLLBACK",
  "BEGIN",
  "START",
  "SET",
  "RESET",
  "CREATE",
  "DO",
  "EXECUTE",
  "PREPARE",
  "DEALLOCATE",
  "LOCK",
  "LISTEN",
  "NOTIFY",
  "MERGE",
  "VACUUM",
]);

const EXPLAIN_FORBIDDEN_KEYWORDS = new Set(["ANALYZE", "ANALYSE"]);

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
}

function isIdentContinue(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57) || code === 36;
}

function matchDollarQuoteTag(sql: string, start: number): string | undefined {
  if (sql[start] !== "$") return undefined;
  let i = start + 1;
  if (i < sql.length && sql[i] === "$") return "$$";
  if (i >= sql.length || !isIdentStart(sql[i]!)) return undefined;
  i += 1;
  while (i < sql.length && sql[i] !== "$" && isIdentContinue(sql[i]!)) {
    i += 1;
  }
  if (i < sql.length && sql[i] === "$") return sql.slice(start, i + 1);
  return undefined;
}

export type SqlValidationResult =
  | { readonly ok: true; readonly sql: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates that a SQL input is a single read-only query statement starting
 * with SELECT, WITH, TABLE, or VALUES, with balanced parentheses, no embedded
 * semicolons, no unclosed literals or nested block comments, and no forbidden
 * write/DDL/session/transaction keywords.
 */
export function validateReadOnlySql(rawSql: string, options?: { forExplain?: boolean }): SqlValidationResult {
  const tokens: Array<{ readonly kind: "word" | "symbol" | "literal"; readonly text: string }> = [];
  let firstTrailingSemicolon = -1;
  let parenDepth = 0;
  let i = 0;

  while (i < rawSql.length) {
    const ch = rawSql[i]!;

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
      i += 1;
      continue;
    }

    // Line comment: -- ...
    if (ch === "-" && rawSql[i + 1] === "-") {
      i += 2;
      while (i < rawSql.length && rawSql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment: /* ... */ (reject unclosed or nested /* to avoid parser differentials)
    if (ch === "/" && rawSql[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === "/" && rawSql[i + 1] === "*") {
          return { ok: false, reason: "Nested block comments are not allowed" };
        }
        if (rawSql[i] === "*" && rawSql[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { ok: false, reason: "Unclosed block comment" };
      continue;
    }

    // Semicolon: only allowed as trailing terminator(s) after a non-empty statement
    if (ch === ";") {
      if (tokens.length === 0) return { ok: false, reason: "Empty statement before semicolon" };
      if (firstTrailingSemicolon === -1) firstTrailingSemicolon = i;
      i += 1;
      continue;
    }

    // Any non-whitespace, non-comment, non-semicolon token after a semicolon is a multi-statement input
    if (firstTrailingSemicolon !== -1) {
      return { ok: false, reason: "Multiple SQL statements are not allowed" };
    }

    // PostgreSQL C-style escape string: E'...' / e'...'
    if ((ch === "e" || ch === "E") && rawSql[i + 1] === "'" && (i === 0 || !isIdentContinue(rawSql[i - 1]!))) {
      i += 2;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === "\\") {
          i += 2;
          continue;
        }
        if (rawSql[i] === "'") {
          if (rawSql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { ok: false, reason: "Unclosed escape string literal" };
      tokens.push({ kind: "literal", text: "''" });
      continue;
    }

    // Standard single-quoted string literal: '...'
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === "'") {
          if (rawSql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { ok: false, reason: "Unclosed string literal" };
      tokens.push({ kind: "literal", text: "''" });
      continue;
    }

    // Double-quoted identifier: "..."
    if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === '"') {
          if (rawSql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return { ok: false, reason: "Unclosed quoted identifier" };
      tokens.push({ kind: "literal", text: '""' });
      continue;
    }

    // Dollar-quoted string literal: $$...$$ or $tag$...$tag$
    const dollarTag = matchDollarQuoteTag(rawSql, i);
    if (dollarTag !== undefined) {
      const closeIndex = rawSql.indexOf(dollarTag, i + dollarTag.length);
      if (closeIndex === -1) return { ok: false, reason: "Unclosed dollar-quoted string literal" };
      i = closeIndex + dollarTag.length;
      tokens.push({ kind: "literal", text: "''" });
      continue;
    }

    // Parentheses balance check (prevents breaking out of subquery wrappers)
    if (ch === "(") {
      parenDepth += 1;
      tokens.push({ kind: "symbol", text: "(" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth < 0) return { ok: false, reason: "Unbalanced closing parenthesis" };
      tokens.push({ kind: "symbol", text: ")" });
      i += 1;
      continue;
    }

    // Unquoted identifier or keyword
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < rawSql.length && isIdentContinue(rawSql[i]!)) i += 1;
      tokens.push({ kind: "word", text: rawSql.slice(start, i) });
      continue;
    }

    // Other symbols / digits / operators
    tokens.push({ kind: "symbol", text: ch });
    i += 1;
  }

  if (parenDepth !== 0) return { ok: false, reason: "Unbalanced parentheses" };
  if (tokens.length === 0) return { ok: false, reason: "Empty SQL statement" };

  const first = tokens[0]!;
  if (first.kind !== "word" || !ALLOWED_START_KEYWORDS.has(first.text.toUpperCase())) {
    return { ok: false, reason: "Statement must start with SELECT, WITH, TABLE, or VALUES" };
  }

  for (const token of tokens) {
    if (token.kind !== "word") continue;
    const upper = token.text.toUpperCase();
    if (FORBIDDEN_KEYWORDS.has(upper)) {
      return { ok: false, reason: `Forbidden SQL keyword: ${upper}` };
    }
    if (options?.forExplain && EXPLAIN_FORBIDDEN_KEYWORDS.has(upper)) {
      return { ok: false, reason: `Forbidden EXPLAIN keyword: ${upper}` };
    }
  }

  const normalized = (firstTrailingSemicolon === -1 ? rawSql : rawSql.slice(0, firstTrailingSemicolon)).trim();
  return { ok: true, sql: normalized };
}

/**
 * Connections the pool may open. A query waiting for a connection still spends
 * its time budget, so the pool holds as many as the host runs at once: the
 * Runtime caps child explorations at 12, and the parent and result queries come
 * on top. Cancelling a statement borrows one more. The default max_connections
 * of PostgreSQL is 100, shared by every client of the server.
 */
export const DEFAULT_PG_CONNECTIONS = 20;

function positiveInteger(value: string | undefined): number | undefined {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Credentials come from the environment owned by the MCP Server process. */
export function poolConfigFromEnv(): pg.PoolConfig {
  return {
    host: process.env.DATA_AGENT_PG_HOST ?? "127.0.0.1",
    port: Number(process.env.DATA_AGENT_PG_PORT ?? 5432),
    user: process.env.DATA_AGENT_PG_USER ?? "postgres",
    password: process.env.DATA_AGENT_PG_PASSWORD,
    database: process.env.DATA_AGENT_PG_DATABASE,
    max: positiveInteger(process.env.DATA_AGENT_PG_CONNECTIONS) ?? DEFAULT_PG_CONNECTIONS,
    connectionTimeoutMillis: 10_000,
    options: "-c default_transaction_read_only=on",
  };
}

/** SQLSTATE 57014 query_canceled: statement_timeout passed or the statement was cancelled. */
function isQueryCanceled(error: unknown): boolean {
  return (error as { code?: string } | undefined)?.code === "57014";
}

const timeoutPayload = (timeoutMs: number | undefined) => ({ error: { code: "QUERY_TIMEOUT", message: `statement stopped by PostgreSQL after ${timeoutMs ?? 0} ms (statement_timeout)` } });

export async function createPgReferenceServer(options: PgReferenceServerOptions) {
  const pool = options.pool;
  const maxPreviewRows = Math.min(options.maxPreviewRows ?? MAX_PREVIEW_LIMIT, MAX_PREVIEW_LIMIT);

  // An idle pooled session can fail (server restart, idle timeout); without a
  // listener the pool's error event would end the process.
  pool.on("error", (error) => console.error("[mcp-pg] idle connection error:", error.message));

  /**
   * Cancels a statement from its own session outside the pool: a saturated
   * pool would queue the cancel behind the work it is meant to stop.
   */
  const cancelStatement = async (processId: number): Promise<void> => {
    const canceller = new pg.Client((pool as unknown as { options: pg.ClientConfig }).options);
    try {
      await canceller.connect();
      await canceller.query("SELECT pg_cancel_backend($1)", [processId]);
    } finally {
      await canceller.end().catch(() => undefined);
    }
  };
  const cancelled = () => Object.assign(new Error("QUERY_CANCELLED"), { code: "57014" });

  /**
   * Runs one statement in a read-only transaction using the PostgreSQL Extended
   * Query protocol (which rejects multi-statement strings at the wire layer).
   * PostgreSQL enforces the statement's own time limit, and a cancelled MCP
   * call cancels the statement on the server; a closed client alone would leave
   * it running.
   */
  const runBounded = async (text: string, timeoutMs: number | undefined, signal: AbortSignal | undefined) => {
    if (signal?.aborted) throw cancelled();
    const client = await pool.connect();
    const processId = (client as unknown as { processID?: number }).processID;
    let cancelling: Promise<void> | undefined;
    const cancel = () => { if (processId !== undefined) cancelling = cancelStatement(processId).catch(() => undefined); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      // The call may have been cancelled while it waited for a connection.
      if (signal?.aborted) throw cancelled();
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL default_transaction_read_only = on");
      if (timeoutMs) await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      // pg v8 only uses Extended Query ('P') for 0-param queries when queryMode is "extended".
      const extendedQuery: pg.QueryConfig & { queryMode: "extended" } = {
        text,
        values: [],
        types: calendarTypes,
        queryMode: "extended",
      };
      const result = await client.query(extendedQuery);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      // A cancel can land after the statement ended. The session is discarded,
      // never reused, so it cannot stop another call's statement.
      await cancelling;
      client.release(cancelling ? true : undefined);
    }
  };
  const failure = (error: unknown, trimmed: string, timeoutMs: number | undefined, signal: AbortSignal | undefined) => {
    if (isQueryCanceled(error)) return signal?.aborted ? { error: { code: "QUERY_CANCELLED" } } : timeoutPayload(timeoutMs);
    return { error: { code: "QUERY_FAILED", message: redact(`${describeError(error)} in ${redact(trimmed)}`).slice(0, 500) } };
  };

  const server = new McpServer({ name: "data-agent-pg-reference", version: "1.0.0" });

  server.tool(
    "execute_query_preview",
    "Run a read-only PostgreSQL query and return a bounded preview",
    {
      sql: z.string().min(1),
      limit: z.number().int().positive().max(MAX_PREVIEW_LIMIT).optional(),
      maxBytes: z.number().int().positive().max(64 * 1024).optional(),
      /** Statement time limit in ms, enforced by PostgreSQL. */
      timeoutMs: z.number().int().positive().optional(),
    },
    async ({ sql, limit, maxBytes, timeoutMs }, extra) => {
      const validated = validateReadOnlySql(sql);
      if (!validated.ok) {
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      }
      const trimmed = validated.sql;
      const effectiveLimit = Math.min(limit ?? DEFAULT_PREVIEW_LIMIT, maxPreviewRows);
      try {
        const result = await runBounded(`SELECT * FROM (${trimmed}\n) __preview LIMIT ${effectiveLimit + 1}`, timeoutMs, extra.signal);
        const columns = result.fields.map((field) => field.name);
        let rows = result.rows.slice(0, effectiveLimit);
        let truncated = result.rows.length > effectiveLimit;
        if (maxBytes !== undefined) {
          while (rows.length > 0 && Buffer.byteLength(JSON.stringify({ rows, columns }), "utf8") > maxBytes) {
            rows = rows.slice(0, -1);
            truncated = true;
          }
          if (Buffer.byteLength(JSON.stringify({ rows, columns }), "utf8") > maxBytes) throw new Error("QUERY_PREVIEW_BYTES_EXCEEDED");
        }
        return { content: [{ type: "text", text: JSON.stringify({ rows, columns, totalRows: result.rows.length, truncated, serverLimit: maxPreviewRows, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify(failure(error, trimmed, timeoutMs, extra.signal)) }] };
      }
    },
  );

  server.tool(
    "explain_query",
    "Compile a read-only PostgreSQL query and return its EXPLAIN plan",
    { sql: z.string().min(1) },
    async ({ sql }, extra) => {
      const validated = validateReadOnlySql(sql, { forExplain: true });
      if (!validated.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      const trimmed = validated.sql;
      try {
        const result = await runBounded(`EXPLAIN ${trimmed}`, undefined, extra.signal);
        const columns = result.fields.map((field) => field.name);
        return { content: [{ type: "text", text: JSON.stringify({ columns, rows: result.rows, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPLAIN_FAILED", message: redact(describeError(error)).slice(0, 300) } }) }] };
      }
    },
  );

  server.tool(
    "execute_query_export",
    "Run one complete bounded read-only PostgreSQL result query",
    {
      sql: z.string().min(1),
      maxRows: z.number().int().positive().max(MAX_EXPORT_ROWS).optional(),
      /** Statement time limit in ms, enforced by PostgreSQL. */
      timeoutMs: z.number().int().positive().optional(),
    },
    async ({ sql, maxRows: requestedMaxRows, timeoutMs }, extra) => {
      const validated = validateReadOnlySql(sql);
      if (!validated.ok) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "FORBIDDEN_SQL" } }) }] };
      const trimmed = validated.sql;
      const rowLimit = Math.min(requestedMaxRows ?? MAX_EXPORT_ROWS, MAX_EXPORT_ROWS);
      try {
        const result = await runBounded(`SELECT * FROM (${trimmed}\n) __result LIMIT ${rowLimit + 1}`, timeoutMs, extra.signal);
        if (result.rows.length > rowLimit) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPORT_ROW_LIMIT_EXCEEDED", rowLimit } }) }] };
        const columns = result.fields.map((field) => field.name);
        return { content: [{ type: "text", text: JSON.stringify({ rows: result.rows, columns, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify(failure(error, trimmed, timeoutMs, extra.signal)) }] };
      }
    },
  );

  server.tool(
    "get_schema",
    "List tables and columns of the PostgreSQL database",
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
    const tables = await pool.query("SELECT table_name AS \"table\" FROM information_schema.tables WHERE table_schema='public'");
    const tableRows = tables.rows as Array<{ table: string }>;
    if (tableRows.length === 0) {
      return { content: [{ type: "text" as const, text: JSON.stringify({ schema: [], contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
    }

    const columnsResult = await pool.query(
      "SELECT table_name AS \"table\", column_name AS name, data_type AS \"dataType\" FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position",
    );
    const constraintsResult = await pool.query(
      `SELECT src_tbl.relname AS "table", con.conname AS "constraintName", CASE con.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY' END AS "constraintType", src_att.attname AS "columnName", ref_tbl.relname AS "referencedTable", ref_att.attname AS "referencedColumn", k.ord::int AS "ordinalPosition" FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class src_tbl ON src_tbl.oid = con.conrelid JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src_tbl.relnamespace JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, ref_attnum, ord) ON true JOIN pg_catalog.pg_attribute src_att ON src_att.attrelid = con.conrelid AND src_att.attnum = k.attnum LEFT JOIN pg_catalog.pg_class ref_tbl ON ref_tbl.oid = con.confrelid AND con.contype = 'f' LEFT JOIN pg_catalog.pg_attribute ref_att ON ref_att.attrelid = con.confrelid AND con.contype = 'f' AND ref_att.attnum = k.ref_attnum WHERE src_ns.nspname = 'public' AND con.contype IN ('p', 'u', 'f') ORDER BY src_tbl.relname, con.conname, k.ord`,
    );

    const columnsByTable = new Map<string, Array<{ name: string; dataType: string }>>();
    for (const row of columnsResult.rows as Array<{ table: string; name: string; dataType: string }>) {
      let list = columnsByTable.get(row.table);
      if (!list) {
        list = [];
        columnsByTable.set(row.table, list);
      }
      list.push({ name: row.name, dataType: row.dataType });
    }

    type ConstraintRow = { table: string; constraintName?: string; constraintType?: string; columnName?: string; referencedTable?: string; referencedColumn?: string };
    const constraintsByTable = new Map<string, ConstraintRow[]>();
    for (const row of constraintsResult.rows as ConstraintRow[]) {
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
      schema.push({ table: t.table, columns: columnsByTable.get(t.table) ?? [], ...(primaryKey.length ? { primaryKey } : {}), ...(uniqueGroups.size ? { uniqueKeys: [...uniqueGroups.values()] } : {}), ...(foreignGroups.size ? { foreignKeys: [...foreignGroups.values()] } : {}) });
    }
    return { content: [{ type: "text" as const, text: JSON.stringify({ schema, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
  }

  async function close() { await pool.end(); }
  return { server, close, contractVersion: DATABASE_MCP_CONTRACT_VERSION };
}

export async function startPgReferenceStdio(pool: Pool): Promise<void> {
  const { server, close } = await createPgReferenceServer({ pool });
  // The host stops the server by closing stdin; ending the pool closes each
  // session cleanly and lets the process exit instead of waiting to be killed.
  process.stdin.once("end", () => { void close().catch(() => undefined).finally(() => process.exit(0)); });
  await server.connect(new StdioServerTransport());
}
