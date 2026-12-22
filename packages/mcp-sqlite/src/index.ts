import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DatabaseSync, type StatementSync } from "node:sqlite";

export const DATABASE_MCP_CONTRACT_VERSION = 1;
const DEFAULT_PREVIEW_LIMIT = 20;
const MAX_PREVIEW_LIMIT = 10_000;
const FORBIDDEN_SQL = /\b(drop|truncate|delete|insert|update|alter|grant|revoke|call|replace|attach|detach|vacuum|pragma)\b/i;
const SQLITE_FORBIDDEN_MESSAGE = "SQLITE_DATABASE_PATH_FORBIDDEN: SQLite database path is not allowed";

export function parseSqlitePathList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const entries = value
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry));
  return entries.length > 0 ? entries : undefined;
}

function normalizeForComparison(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function resolveCanonicalPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      throw new Error(SQLITE_FORBIDDEN_MESSAGE);
    }
    try {
      if (lstatSync(resolved).isSymbolicLink()) {
        throw new Error(SQLITE_FORBIDDEN_MESSAGE);
      }
    } catch (statError) {
      if (statError instanceof Error && statError.message === SQLITE_FORBIDDEN_MESSAGE) throw statError;
    }
    const trailing: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...trailing);
      trailing.unshift(path.basename(current));
      current = parent;
      try {
        return path.join(realpathSync(current), ...trailing);
      } catch (ancestorError) {
        const ancestorCode = (ancestorError as NodeJS.ErrnoException | undefined)?.code;
        if (ancestorCode !== "ENOENT" && ancestorCode !== "ENOTDIR") {
          throw new Error(SQLITE_FORBIDDEN_MESSAGE);
        }
      }
    }
  }
}

function isWithinOrEqual(target: string, root: string): boolean {
  const rel = path.relative(normalizeForComparison(root), normalizeForComparison(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isStrictlyWithin(target: string, root: string): boolean {
  const rel = path.relative(normalizeForComparison(root), normalizeForComparison(target));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function assertSqlitePathAllowed(
  databasePath: string,
  allowedRoots?: readonly string[],
  deniedPaths?: readonly string[],
): string {
  if (allowedRoots === undefined && (!deniedPaths || deniedPaths.length === 0)) {
    return databasePath;
  }
  const canonicalTarget = resolveCanonicalPath(databasePath);
  if (deniedPaths) {
    for (const denied of deniedPaths) {
      if (isWithinOrEqual(canonicalTarget, resolveCanonicalPath(denied))) {
        throw new Error(SQLITE_FORBIDDEN_MESSAGE);
      }
    }
  }
  if (allowedRoots !== undefined) {
    const allowed = allowedRoots.some((root) => isStrictlyWithin(canonicalTarget, resolveCanonicalPath(root)));
    if (!allowed) {
      throw new Error(SQLITE_FORBIDDEN_MESSAGE);
    }
  }
  return canonicalTarget;
}

function readonlySql(sql: string): { allowed: true } | { allowed: false; reason: string } {
  if (FORBIDDEN_SQL.test(sql)) return { allowed: false, reason: "Statement contains a high-risk SQL operation" };
  if (sql.includes(";")) return { allowed: false, reason: "Multiple SQL statements are not supported" };
  return { allowed: true };
}
export interface SqliteServerOptions {
  databasePath: string;
  maxPreviewRows?: number;
  allowedRoots?: readonly string[];
  deniedPaths?: readonly string[];
}

function forbiddenSql(reason: string) {
  const message = `${reason}. Only read-only SELECT/WITH queries are supported; rewrite the request without write operations or multiple statements.`;
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: { code: "FORBIDDEN_SQL", message } }) }] };
}

/**
 * Cells as the server has always returned them: integers as JavaScript numbers
 * (precision past 2^53 is lost, as before) and BLOBs as Buffers. node:sqlite
 * would otherwise throw on out-of-range integers and return Uint8Arrays.
 */
function cell(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) return Buffer.from(value);
  return value;
}

function rowsOf(rows: Iterable<unknown>): Iterable<Record<string, unknown>> {
  return (function* () {
    for (const row of rows) yield Object.fromEntries(Object.entries(row as Record<string, unknown>).map(([key, value]) => [key, cell(value)]));
  })();
}

function readStatement(db: DatabaseSync, sql: string): StatementSync {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

/**
 * The database contract MCP server for one SQLite file. The file is opened
 * read-only, so no statement can change it whatever passes the SQL guard.
 */
export function createSqliteServer(options: SqliteServerOptions) {
  const allowedRoots = options.allowedRoots ?? parseSqlitePathList(process.env.DATA_AGENT_SQLITE_ALLOWED_DIRS);
  const deniedPaths = options.deniedPaths ?? parseSqlitePathList(process.env.DATA_AGENT_SQLITE_DENIED_PATHS);
  const resolvedDatabasePath = assertSqlitePathAllowed(options.databasePath, allowedRoots, deniedPaths);
  const db = new DatabaseSync(resolvedDatabasePath, { readOnly: true });
  const maxRows = Math.min(options.maxPreviewRows ?? MAX_PREVIEW_LIMIT, MAX_PREVIEW_LIMIT);

  const server = new McpServer(
    { name: "data-agent-sqlite", version: "1.0.0" },
    { capabilities: { resources: {} } },
  );

  const previewShape = {
    sql: z.string().min(1),
    limit: z.number().int().positive().max(MAX_PREVIEW_LIMIT).optional(),
    maxBytes: z.number().int().positive().max(64 * 1024).optional(),
  };
  server.tool(
    "execute_query_preview",
    "Run a read-only SQLite query and return a bounded preview",
    previewShape,
    async ({ sql, limit, maxBytes }, extra) => {
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      const guard = readonlySql(trimmed);
      if (!guard.allowed) return forbiddenSql(guard.reason);
      if (!/^(?:SELECT|WITH)\b/i.test(trimmed)) return forbiddenSql("Only SELECT/WITH statements are supported");
      if (extra.signal?.aborted) return { content: [{ type: "text" as const, text: JSON.stringify({ error: { code: "QUERY_CANCELLED" } }) }] };
      const effectiveLimit = Math.min(limit ?? DEFAULT_PREVIEW_LIMIT, maxRows);
      const statement = readStatement(db, `SELECT * FROM (${trimmed}) __preview LIMIT ?`);
      const columns: string[] = statement.columns().map((column: { name: string }) => column.name);
      const rows: any[] = [];
      let truncated = false;
      const byteLimit = maxBytes === undefined ? undefined : Math.max(1_024, maxBytes - 512);
      // The size of JSON.stringify({ columns, rows }), kept as rows are added: each row adds its own JSON and a comma.
      let bytes = Buffer.byteLength(JSON.stringify({ columns, rows: [] }), "utf8");
      for (const row of rowsOf(statement.iterate(effectiveLimit + 1))) {
        if (extra.signal?.aborted) return { content: [{ type: "text" as const, text: JSON.stringify({ error: { code: "QUERY_CANCELLED" } }) }] };
        const nextBytes = bytes + Buffer.byteLength(JSON.stringify(row), "utf8") + (rows.length > 0 ? 1 : 0);
        if (rows.length + 1 > effectiveLimit || (byteLimit !== undefined && nextBytes > byteLimit)) {
          truncated = true;
          break;
        }
        rows.push(row);
        bytes = nextBytes;
      }
      return { content: [{ type: "text", text: JSON.stringify({ columns, rows, totalRows: rows.length + (truncated ? 1 : 0), truncated, serverLimit: maxRows, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
    },
  );

  server.tool(
    "execute_query_export",
    "Run one complete bounded read-only SQLite result query",
    { sql: z.string().min(1), maxRows: z.number().int().positive().max(100000).optional() },
    async ({ sql, maxRows: requestedMaxRows }) => {
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      const guard = readonlySql(trimmed);
      if (!guard.allowed) return forbiddenSql(guard.reason);
      if (!/^(?:SELECT|WITH)\b/i.test(trimmed)) return forbiddenSql("Only SELECT/WITH statements are supported");
      const rowLimit = Math.min(requestedMaxRows ?? 100000, 100000);
      const statement = readStatement(db, `SELECT * FROM (${trimmed}) __result LIMIT ?`);
      const columns: string[] = statement.columns().map((column: { name: string }) => column.name);
      const rows = [...rowsOf(statement.all(rowLimit + 1))];
      if (rows.length > rowLimit) return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPORT_ROW_LIMIT_EXCEEDED", rowLimit } }) }] };
      return { content: [{ type: "text", text: JSON.stringify({ rows, columns, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
    },
  );

  server.tool(
    "explain_query",
    "Compile a read-only SQLite query and return its EXPLAIN QUERY PLAN",
    { sql: z.string().min(1) },
    async ({ sql }) => {
      const trimmed = sql.trim().replace(/;+\s*$/, "");
      const guard = readonlySql(trimmed);
      if (!guard.allowed) return forbiddenSql(guard.reason);
      try {
        const statement = readStatement(db, `EXPLAIN QUERY PLAN ${trimmed}`);
        const columns: string[] = statement.columns().map((column: { name: string }) => column.name);
        const rows = [...rowsOf(statement.all())];
        return { content: [{ type: "text", text: JSON.stringify({ columns, rows, truncated: false, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
      } catch (error) {
        return { content: [{ type: "text", text: JSON.stringify({ error: { code: "EXPLAIN_FAILED", message: String((error as Error).message).slice(0, 300) } }) }] };
      }
    },
  );

  // Prepared once; names are bound, not spliced: a table such as Db-IMDB__Movie is no bare identifier.
  // Views are listed with the tables, as the MySQL and PostgreSQL servers list theirs.
  // SQLite's own tables start with "sqlite_"; the escape keeps "_" literal, so sqlite-sakila__actor stays listed.
  const listTables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, rowid");
  const tableInfo = db.prepare("SELECT * FROM pragma_table_info(?)");
  const indexList = db.prepare("SELECT * FROM pragma_index_list(?)");
  const indexInfo = db.prepare("SELECT * FROM pragma_index_info(?)");
  const foreignKeyList = db.prepare("SELECT * FROM pragma_foreign_key_list(?)");

  server.tool(
    "get_schema",
    "List tables, views and columns of the SQLite database",
    {},
    async () => {
      const tables = listTables.all();
      const rawTables = tables.map((t: any) => {
        const columns = tableInfo.all(t.name) as Array<{ name: string; type?: string; pk?: number }>;
        const primaryKey = columns.filter((column) => Number(column.pk) > 0).sort((left, right) => Number(left.pk) - Number(right.pk)).map((column) => column.name);
        const indexes = indexList.all(t.name) as Array<{ name: string; unique?: number }>;
        const uniqueKeys = indexes.filter((index) => Number(index.unique) === 1).flatMap((index) => {
          const entries = indexInfo.all(index.name) as Array<{ name?: string; seqno?: number }>;
          return [entries.sort((left, right) => Number(left.seqno) - Number(right.seqno)).flatMap((entry) => entry.name ? [entry.name] : [])];
        }).filter((key) => key.length > 0);
        const foreignRows = foreignKeyList.all(t.name) as Array<{ id?: number; seq?: number; from?: string; table?: string; to?: string | null }>;
        return { name: t.name as string, columns, primaryKey, uniqueKeys, foreignRows };
      });
      const primaryKeyByTable = new Map(rawTables.map((item) => [item.name.toLowerCase(), item.primaryKey]));
      const schema = rawTables.map((item) => {
        const foreignKeys = [...new Set(item.foreignRows.map((row) => row.id).filter((id): id is number => id !== undefined))].flatMap((id) => {
          const rows = item.foreignRows.filter((row) => row.id === id).sort((left, right) => Number(left.seq) - Number(right.seq));
          const first = rows[0];
          if (!first?.table) return [];
          const fromColumns = rows.flatMap((row) => row.from ? [row.from] : []);
          const explicitTargetColumns = rows.flatMap((row) => row.to ? [row.to] : []);
          const parentPk = explicitTargetColumns.length === 0 ? primaryKeyByTable.get(first.table.toLowerCase()) : undefined;
          const targetColumns = explicitTargetColumns.length > 0
            ? explicitTargetColumns
            : parentPk && parentPk.length === fromColumns.length
              ? parentPk
              : [];
          return [{ columns: fromColumns, references: { table: first.table, columns: targetColumns } }];
        });
        return {
          table: item.name,
          columns: item.columns,
          ...(item.primaryKey.length ? { primaryKey: item.primaryKey } : {}),
          ...(item.uniqueKeys.length ? { uniqueKeys: item.uniqueKeys } : {}),
          ...(foreignKeys.length ? { foreignKeys } : {}),
        };
      });
      return { content: [{ type: "text", text: JSON.stringify({ schema, contractVersion: DATABASE_MCP_CONTRACT_VERSION }) }] };
    },
  );

  // Publication remains an Answering operation; this tool only returns the
  // complete bounded rows needed to seal one immutable Result Candidate.
  return { server, db, close: () => db.close(), contractVersion: DATABASE_MCP_CONTRACT_VERSION, maxRows };
}

export async function startSqliteStdio(options: SqliteServerOptions): Promise<void> {
  const { server } = createSqliteServer(options);
  await server.connect(new StdioServerTransport());
}
