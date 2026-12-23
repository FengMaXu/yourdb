import { constants as fsConstants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Allowlisted Python interpreter basenames:
 * python, python3, python3.x, pythonw, pythonw3, pythonw3.x (with optional .exe).
 */
const PYTHON_BASENAME_PATTERN = /^pythonw?(?:3(?:\.\d+)?)?(?:\.exe)?$/i;

export interface PythonExecutableValidationOptions {
  /** Directories (such as user-writable workspaces) that must never host a Python executable. */
  readonly deniedRoots?: readonly string[];
}

export function isAllowlistedPythonBasename(fileName: string): boolean {
  return PYTHON_BASENAME_PATTERN.test(fileName);
}

function normalizeForComparison(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function isWithinOrEqual(target: string, root: string): boolean {
  const rel = path.relative(normalizeForComparison(root), normalizeForComparison(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function resolveCanonicalAncestor(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  try {
    return await realpath(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return resolved;
    }
    const trailing: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...trailing);
      trailing.unshift(path.basename(current));
      current = parent;
      try {
        return path.join(await realpath(current), ...trailing);
      } catch (ancestorError) {
        const ancestorCode = (ancestorError as NodeJS.ErrnoException | undefined)?.code;
        if (ancestorCode !== "ENOENT" && ancestorCode !== "ENOTDIR") {
          return resolved;
        }
      }
    }
  }
}

/**
 * Validates that a user-configured Python executable path refers to a real,
 * regular, executable Python interpreter outside any denied (e.g. workspace)
 * directory. Validates both the configured path and its resolved realpath so
 * legitimate symlinks (pyenv, Homebrew, virtualenv) work while symlinks to
 * arbitrary binaries are rejected.
 */
export async function validatePythonExecutable(
  executable: unknown,
  options: PythonExecutableValidationOptions = {},
): Promise<string> {
  if (typeof executable !== "string") {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable path must be a string");
  }
  const trimmed = executable.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable path is empty or malformed");
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable path must be absolute");
  }

  const normalized = path.resolve(trimmed);
  const configuredBasename = path.basename(normalized);
  if (!isAllowlistedPythonBasename(configuredBasename)) {
    throw new Error(`PYTHON_EXECUTABLE_INVALID: '${configuredBasename}' is not an allowlisted Python interpreter`);
  }

  let canonicalPath: string;
  try {
    // Ensure the configured entry itself exists before resolving symlinks.
    await lstat(normalized);
    canonicalPath = await realpath(normalized);
  } catch {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable does not exist");
  }

  const canonicalBasename = path.basename(canonicalPath);
  if (!isAllowlistedPythonBasename(canonicalBasename)) {
    throw new Error(`PYTHON_EXECUTABLE_INVALID: resolved target '${canonicalBasename}' is not an allowlisted Python interpreter`);
  }

  let targetStat;
  try {
    targetStat = await stat(canonicalPath);
  } catch {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable is not accessible");
  }
  if (!targetStat.isFile()) {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable must be a regular file");
  }

  try {
    const mode = process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK;
    await access(canonicalPath, mode);
  } catch {
    throw new Error("PYTHON_EXECUTABLE_INVALID: Python executable is not executable");
  }

  if (options.deniedRoots && options.deniedRoots.length > 0) {
    for (const root of options.deniedRoots) {
      const canonicalRoot = await resolveCanonicalAncestor(root);
      const lexicalRoot = path.resolve(root);
      if (
        isWithinOrEqual(canonicalPath, canonicalRoot)
        || isWithinOrEqual(normalized, canonicalRoot)
        || isWithinOrEqual(normalized, lexicalRoot)
      ) {
        throw new Error("PYTHON_EXECUTABLE_FORBIDDEN: Python executable cannot reside inside a workspace directory");
      }
    }
  }

  // Return the normalized configured path (not dereferenced) so virtualenv
  // symlinks preserve argv[0] and locate their pyvenv.cfg.
  return normalized;
}
