import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

/**
 * Confinement policy for SQLite database files.
 * - `allowedRoots`: when defined, the canonical target file must reside inside at least one root directory.
 * - `deniedPaths`: canonical files or directories that are always rejected, even if inside an allowed root.
 */
export interface SqlitePathPolicy {
  readonly allowedRoots?: readonly string[];
  readonly deniedPaths?: readonly string[];
}

const SQLITE_FORBIDDEN_MESSAGE = "SQLITE_DATABASE_PATH_FORBIDDEN: SQLite 数据库路径不在允许访问的目录内";

export function parseSqlitePathList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const entries = value
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry));
  return entries.length > 0 ? entries : undefined;
}

export function resolveDefaultSqlitePolicy(
  dataRoot: string,
  host: "electron" | "web",
  override?: SqlitePathPolicy,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SqlitePathPolicy {
  const resolvedRoot = path.resolve(dataRoot);
  const metadataDir = path.join(resolvedRoot, "metadata");
  const configuredDenied = parseSqlitePathList(env.DATA_AGENT_SQLITE_DENIED_PATHS) ?? [];
  const deniedPaths = [metadataDir, ...configuredDenied, ...(override?.deniedPaths ?? [])];
  if (host === "web") {
    const configuredAllowed = parseSqlitePathList(env.DATA_AGENT_SQLITE_ALLOWED_DIRS);
    const allowedRoots = override?.allowedRoots ?? configuredAllowed ?? [
      path.join(resolvedRoot, "samples"),
      path.join(resolvedRoot, "databases"),
    ];
    return { allowedRoots, deniedPaths };
  }
  return {
    ...(override?.allowedRoots !== undefined ? { allowedRoots: override.allowedRoots } : {}),
    deniedPaths,
  };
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

/**
 * Validates a SQLite connection path against `policy` using canonical `realpath` checks.
 */
export function validateSqliteDatabasePath(database: unknown, policy?: SqlitePathPolicy): string {
  const file = database === undefined || database === null ? "" : String(database).trim();
  if (!file) throw new Error("SQLITE_DATABASE_FILE_REQUIRED: 请填写 SQLite 数据库文件路径");
  if (!path.isAbsolute(file)) throw new Error(`SQLITE_DATABASE_PATH_NOT_ABSOLUTE: 请填写完整路径（${file}）`);
  if (!policy || (policy.allowedRoots === undefined && (!policy.deniedPaths || policy.deniedPaths.length === 0))) {
    return file;
  }
  const canonicalTarget = resolveCanonicalPath(file);
  if (policy.deniedPaths) {
    for (const denied of policy.deniedPaths) {
      if (isWithinOrEqual(canonicalTarget, resolveCanonicalPath(denied))) {
        throw new Error(SQLITE_FORBIDDEN_MESSAGE);
      }
    }
  }
  if (policy.allowedRoots !== undefined) {
    const allowed = policy.allowedRoots.some((root) => isStrictlyWithin(canonicalTarget, resolveCanonicalPath(root)));
    if (!allowed) {
      throw new Error(SQLITE_FORBIDDEN_MESSAGE);
    }
  }
  return canonicalTarget;
}
