import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  canonicalizeKnowledgePath,
  isProtectedSystemPath,
  resolveContainedKnowledgeTarget,
} from "./knowledge-path.js";

export type KnowledgeWriteOperation = "append_learning" | "write_draft" | "update_schema";

const CANONICAL_DOCS = ["doc/business.md", "doc/rules.md", "doc/query_patterns.md", ".pi/SYSTEM.md"];

export class KnowledgeWriteDeniedError extends Error {
  constructor(message: string) { super(message); this.name = "KnowledgeWriteDeniedError"; }
}

export interface KnowledgeWriteResult { operation: KnowledgeWriteOperation; path: string; bytesWritten: number }

function normalizeLearning(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
}

function learningAlreadyExists(previous: string, candidate: string): boolean {
  const normalizedCandidate = normalizeLearning(candidate);
  if (!normalizedCandidate) return false;
  if (previous.includes(candidate.trim())) return true;
  return previous
    .split(/\n(?=### )|\n---+\s*\n/)
    .some((block) => normalizeLearning(block) === normalizedCandidate);
}

export class KnowledgeWriter {
  readonly root: string;
  private readonly auditPath: string;
  private readonly isBuiltin: (relativePath: string) => boolean;
  constructor(root: string, auditPath?: string, options: { readonly isBuiltin?: (relativePath: string) => boolean } = {}) {
    this.root = path.resolve(root);
    this.auditPath = auditPath ?? path.join(this.root, ".audit.log");
    this.isBuiltin = options.isBuiltin ?? (() => false);
  }
  private assertPolicyAllowed(operation: KnowledgeWriteOperation, canonicalPath: string): void {
    if (isProtectedSystemPath(canonicalPath)) throw new KnowledgeWriteDeniedError("SYSTEM_PROMPT_IMMUTABLE");
    // A user-root copy would silently override the built-in document.
    if (this.isBuiltin(canonicalPath)) throw new KnowledgeWriteDeniedError(`BUILTIN_WRITE_DENIED:${canonicalPath}`);
    if (CANONICAL_DOCS.includes(canonicalPath) && operation !== "update_schema") throw new KnowledgeWriteDeniedError(`CANONICAL_WRITE_DENIED:${canonicalPath}`);
    if (operation === "append_learning" && !canonicalPath.startsWith("doc/learning")) throw new KnowledgeWriteDeniedError("LEARNING_APPEND_ONLY");
  }
  assertAllowed(operation: KnowledgeWriteOperation, relativePath: string): void {
    const { canonicalPath } = canonicalizeKnowledgePath(this.root, relativePath);
    this.assertPolicyAllowed(operation, canonicalPath);
  }
  async write(operation: KnowledgeWriteOperation, relativePath: string, content: string): Promise<KnowledgeWriteResult> {
    const { canonicalPath, resolvedRoot, target } = canonicalizeKnowledgePath(this.root, relativePath);
    this.assertPolicyAllowed(operation, canonicalPath);
    const { realTarget, realCanonicalPath } = await resolveContainedKnowledgeTarget(resolvedRoot, target);
    this.assertPolicyAllowed(operation, realCanonicalPath);
    await mkdir(path.dirname(realTarget), { recursive: true });
    if (operation === "append_learning") {
      let previous = ""; try { previous = await readFile(realTarget, "utf8"); } catch { /* new file */ }
      if (learningAlreadyExists(previous, content)) {
        await this.audit(operation, realCanonicalPath);
        return { operation, path: realCanonicalPath, bytesWritten: 0 };
      }
      await writeFile(realTarget, previous + (previous.endsWith("\n") || previous === "" ? "" : "\n") + content + "\n", "utf8");
      await this.audit(operation, realCanonicalPath);
      return { operation, path: realCanonicalPath, bytesWritten: content.length };
    }
    const temp = `${realTarget}.${randomUUID()}.tmp`;
    await writeFile(temp, content, "utf8");
    await rename(temp, realTarget);
    await this.audit(operation, realCanonicalPath);
    return { operation, path: realCanonicalPath, bytesWritten: (await stat(realTarget)).size };
  }
  private async audit(operation: string, relativePath: string): Promise<void> {
    await mkdir(path.dirname(this.auditPath), { recursive: true });
    await appendFile(this.auditPath, `${JSON.stringify({ id: randomUUID(), timestamp: Date.now(), operation, path: relativePath })}\n`, "utf8");
  }
}
