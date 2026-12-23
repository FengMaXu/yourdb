import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export interface CanonicalKnowledgePath {
  readonly canonicalPath: string;
  readonly resolvedRoot: string;
  readonly target: string;
}

export interface ContainedKnowledgeTarget {
  readonly realTarget: string;
  readonly realCanonicalPath: string;
}

function isDrivePrefixed(value: string): boolean {
  return /^[a-zA-Z]:/.test(value);
}

function isStrictlyInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && rel !== "." && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function isSameOrInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}

/**
 * Normalize a relative knowledge path for read-only lookups such as `isBuiltinPath`.
 * Returns `null` for empty, absolute, null-byte, or root-escaping paths.
 */
export function normalizeKnowledgeLookupPath(candidate: string): string | null {
  if (!candidate || candidate.includes("\0")) return null;
  const slashNormalized = candidate.replaceAll("\\", "/");
  if (slashNormalized.startsWith("/") || isDrivePrefixed(slashNormalized)) return null;
  const normalized = path.posix.normalize(slashNormalized).replace(/\/+$/, "");
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) return null;
  return normalized;
}

/**
 * Canonicalize a relative knowledge write path and verify lexical containment under `root`.
 * Rejects null bytes, absolute paths, drive-letter paths, empty/root targets, and any `..` segments.
 */
export function canonicalizeKnowledgePath(root: string, candidate: string): CanonicalKnowledgePath {
  if (!candidate || candidate.includes("\0")) throw new Error("KNOWLEDGE_PATH_ESCAPE");
  const slashNormalized = candidate.replaceAll("\\", "/");
  if (slashNormalized.startsWith("/") || isDrivePrefixed(slashNormalized) || path.isAbsolute(candidate)) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }
  if (slashNormalized.split("/").some((segment) => segment === "..")) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }
  const posixNormalized = path.posix.normalize(slashNormalized).replace(/\/+$/, "");
  if (!posixNormalized || posixNormalized === "." || posixNormalized === ".." || posixNormalized.startsWith("../")) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }

  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, posixNormalized);
  if (!isStrictlyInside(resolvedRoot, target)) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }
  const canonicalPath = path.relative(resolvedRoot, target).split(path.sep).join("/");
  if (!canonicalPath || canonicalPath === "." || canonicalPath === ".." || canonicalPath.startsWith("../")) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }
  return { canonicalPath, resolvedRoot, target };
}

/**
 * True when a canonical POSIX relative path targets immutable system prompt files (`.pi`, `.pi/...`, or `agent.md`).
 */
export function isProtectedSystemPath(canonicalPath: string): boolean {
  const lower = canonicalPath.toLowerCase();
  return lower === ".pi" || lower.startsWith(".pi/") || lower === "agent.md";
}

/**
 * Verify that `target` and its deepest existing ancestor (including `target` itself if it exists)
 * remain strictly inside the realpath of `resolvedRoot`, rejecting escaping or dangling symlinks.
 * Returns the resolved filesystem target and its canonical POSIX relative path under `realRoot`
 * so callers can re-apply policy checks after symlink resolution.
 */
export async function resolveContainedKnowledgeTarget(
  resolvedRoot: string,
  target: string,
): Promise<ContainedKnowledgeTarget> {
  let realRoot: string;
  try {
    realRoot = await realpath(resolvedRoot);
  } catch (error) {
    if (!isEnoent(error)) throw error;
    // If resolvedRoot does not exist yet, verify it is not a dangling symlink.
    try {
      await lstat(resolvedRoot);
      throw new Error("KNOWLEDGE_PATH_ESCAPE");
    } catch (lstatError) {
      if (!isEnoent(lstatError)) throw lstatError;
    }
    const fallbackCanonical = path.relative(resolvedRoot, target).split(path.sep).join("/");
    if (!fallbackCanonical || fallbackCanonical === "." || fallbackCanonical === ".." || fallbackCanonical.startsWith("../")) {
      throw new Error("KNOWLEDGE_PATH_ESCAPE");
    }
    return { realTarget: target, realCanonicalPath: fallbackCanonical };
  }

  let current = target;
  while (true) {
    try {
      await lstat(current);
      break;
    } catch (error) {
      if (!isEnoent(error)) throw error;
      const parent = path.dirname(current);
      if (parent === current || !isSameOrInside(resolvedRoot, parent)) {
        current = resolvedRoot;
        break;
      }
      current = parent;
    }
  }

  let realCurrent: string;
  try {
    realCurrent = await realpath(current);
  } catch (error) {
    // A symlink whose target does not exist (dangling symlink) must be rejected before write/mkdir.
    if (isEnoent(error)) throw new Error("KNOWLEDGE_PATH_ESCAPE");
    throw error;
  }

  if (!isSameOrInside(realRoot, realCurrent)) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }

  const remaining = path.relative(current, target);
  const realTarget = remaining ? path.resolve(realCurrent, remaining) : realCurrent;
  if (!isStrictlyInside(realRoot, realTarget)) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }

  const realCanonicalPath = path.relative(realRoot, realTarget).split(path.sep).join("/");
  if (!realCanonicalPath || realCanonicalPath === "." || realCanonicalPath === ".." || realCanonicalPath.startsWith("../")) {
    throw new Error("KNOWLEDGE_PATH_ESCAPE");
  }

  return { realTarget, realCanonicalPath };
}
