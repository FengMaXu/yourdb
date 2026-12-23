import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeWriter, KnowledgeWriteDeniedError } from "./knowledge-write.js";

const dirLinkType = process.platform === "win32" ? "junction" : "dir";

async function readAuditLog(auditPath: string): Promise<Array<{ operation: string; path: string }>> {
  return (await readFile(auditPath, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

describe("KnowledgeWriter", () => {
  it("appends learning and writes drafts atomically with audit", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-kwrite-"));
    await mkdir(join(root, "doc"), { recursive: true });
    await writeFile(join(root, "doc", "learning.md"), "# Learning\n", "utf8");
    const writer = new KnowledgeWriter(root);
    await writer.write("append_learning", "doc/learning.md", "wrong join caused duplicate rows");
    expect(await readFile(join(root, "doc", "learning.md"), "utf8")).toContain("duplicate rows");
    const learningBlock = "### 错误: duplicate join\n\n**说明**: remove repeated business entities before joining";
    await writer.write("append_learning", "doc/learning.md", learningBlock);
    const duplicate = await writer.write("append_learning", "doc/learning.md", learningBlock.replace(/\n/g, "\r\n"));
    expect(duplicate.bytesWritten).toBe(0);
    expect((await readFile(join(root, "doc", "learning.md"), "utf8")).split("duplicate join")).toHaveLength(2);
    await writer.write("write_draft", "drafts/note.md", "draft text");
    expect(await readFile(join(root, "drafts", "note.md"), "utf8")).toBe("draft text");
    expect(await readAuditLog(writer.auditPath)).toHaveLength(4);
    await rm(root, { recursive: true, force: true });
  });

  it("denies canonical business writes and system prompt edits", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-kdeny-"));
    try {
      const writer = new KnowledgeWriter(root);
      await expect(writer.write("write_draft", "doc/business.md", "x")).rejects.toThrow("CANONICAL_WRITE_DENIED");
      await expect(writer.write("update_schema", ".pi/SYSTEM.md", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      await expect(writer.write("write_draft", ".pi", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      await expect(writer.write("write_draft", "agent.md", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("blocks .., ./, backslash, null-byte, and absolute traversal bypasses and returns canonical paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "data-agent-ktraversal-"));
    try {
      const writer = new KnowledgeWriter(root, undefined, {
        isBuiltin: (relativePath) => relativePath === "doc/builtin_rules.md",
      });

      await expect(writer.write("write_draft", "draft/../.pi/AUDIT_MARKER.md", "# AUDIT_MARKER")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "draft/../agent.md", "# AUDIT_MARKER")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("append_learning", "doc/learning/../business.md", "AUDIT_MARKER")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "draft/../doc/builtin_rules.md", "AUDIT_MARKER")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "draft\\..\\.pi\\SYSTEM.md", "AUDIT_MARKER")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "/etc/passwd", "x")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "C:\\Windows\\win.ini", "x")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "doc/notes.md\0.txt", "x")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");

      await expect(writer.write("write_draft", "./.pi/SYSTEM.md", "x")).rejects.toBeInstanceOf(KnowledgeWriteDeniedError);
      await expect(writer.write("write_draft", "././.pi/SYSTEM.md", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      await expect(writer.write("write_draft", ".\\.pi\\SYSTEM.md", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      await expect(writer.write("write_draft", "./agent.md", "x")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      await expect(writer.write("write_draft", "././doc/business.md", "x")).rejects.toThrow("CANONICAL_WRITE_DENIED:doc/business.md");
      await expect(writer.write("write_draft", "././doc/builtin_rules.md", "x")).rejects.toThrow("BUILTIN_WRITE_DENIED:doc/builtin_rules.md");
      await expect(writer.write("append_learning", "./doc/notes.md", "x")).rejects.toThrow("LEARNING_APPEND_ONLY");

      const learning = await writer.write("append_learning", "./doc/learning/2026.md", "normalized learning");
      expect(learning.path).toBe("doc/learning/2026.md");
      expect(await readFile(join(root, "doc", "learning", "2026.md"), "utf8")).toContain("normalized learning");

      const draft = await writer.write("write_draft", ".\\docs\\note.md", "clean draft");
      expect(draft.path).toBe("docs/note.md");
      expect(await readFile(join(root, "docs", "note.md"), "utf8")).toBe("clean draft");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects symlinks escaping root or pointing into protected paths before writing", async () => {
    const base = await mkdtemp(join(tmpdir(), "data-agent-ksymlink-"));
    const root = join(base, "knowledge");
    const outside = join(base, "outside");
    try {
      await mkdir(join(root, ".pi"), { recursive: true });
      await mkdir(join(root, "doc"), { recursive: true });
      await mkdir(outside, { recursive: true });
      await writeFile(join(root, ".pi", "SYSTEM.md"), "original system", "utf8");
      await writeFile(join(root, "doc", "business.md"), "original business", "utf8");

      await symlink(outside, join(root, "escape-dir"), dirLinkType);
      await symlink(join(root, ".pi"), join(root, "pi-alias"), dirLinkType);

      const writer = new KnowledgeWriter(root);
      await expect(writer.write("write_draft", "escape-dir/nested/pwn.md", "bad")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
      await expect(writer.write("write_draft", "pi-alias/SYSTEM.md", "bad")).rejects.toThrow("SYSTEM_PROMPT_IMMUTABLE");
      expect(await readFile(join(root, ".pi", "SYSTEM.md"), "utf8")).toBe("original system");

      if (process.platform !== "win32") {
        await symlink(join(outside, "dangling.md"), join(root, "doc", "dangling.md"));
        await symlink(join(root, "doc", "business.md"), join(root, "doc", "biz-alias.md"));
        await expect(writer.write("write_draft", "doc/dangling.md", "bad")).rejects.toThrow("KNOWLEDGE_PATH_ESCAPE");
        await expect(writer.write("write_draft", "doc/biz-alias.md", "bad")).rejects.toThrow("CANONICAL_WRITE_DENIED:doc/business.md");
        expect(await readFile(join(root, "doc", "business.md"), "utf8")).toBe("original business");
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
