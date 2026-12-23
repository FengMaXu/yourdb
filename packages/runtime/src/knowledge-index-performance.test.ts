import { describe, expect, it, vi, beforeEach } from "vitest";
import { mkdtemp, mkdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fsSpies = vi.hoisted(() => ({
  readFilePaths: [] as string[],
  readdirPaths: [] as string[],
}));

const boundedReadSpies = vi.hoisted(() => ({
  boundTextByLinesCalls: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: ((...args: Parameters<typeof actual.readFile>) => {
      fsSpies.readFilePaths.push(String(args[0]));
      return actual.readFile(...args);
    }) as typeof actual.readFile,
    readdir: ((...args: Parameters<typeof actual.readdir>) => {
      fsSpies.readdirPaths.push(String(args[0]));
      return actual.readdir(...args);
    }) as typeof actual.readdir,
  };
});

vi.mock("./bounded-read.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./bounded-read.js")>();
  return {
    ...actual,
    boundTextByLines: ((...args: Parameters<typeof actual.boundTextByLines>) => {
      boundedReadSpies.boundTextByLinesCalls += 1;
      return actual.boundTextByLines(...args);
    }) as typeof actual.boundTextByLines,
  };
});

import { KnowledgeIndex, type KnowledgeHit } from "./knowledge.js";

const doc = (knowledgeId: string, body: string, usage?: "method") =>
  [
    "---",
    `knowledgeId: ${knowledgeId}`,
    `name: ${knowledgeId}`,
    `description: ${knowledgeId} description`,
    ...(usage ? [`usage: ${usage}`] : []),
    "---",
    "",
    body,
    "",
  ].join("\n");

function referenceTokenize(text: string): string[] {
  const ascii = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const cjk = text.match(/[\u4e00-\u9fff]/g) ?? [];
  const bigrams: string[] = [];
  for (let i = 0; i < cjk.length - 1; i++) {
    const first = cjk[i];
    const second = cjk[i + 1];
    if (first && second) bigrams.push(first + second);
  }
  if (cjk.length === 1 && cjk[0]) bigrams.push(cjk[0]);
  return [...ascii, ...bigrams];
}

/** Reference baseline unindexed BM25 implementation for exact score parity assertions. */
function referenceSearch(
  index: KnowledgeIndex,
  query: string,
  limit = 8,
  pathFilter?: (relativePath: string, knowledgeId: string) => boolean,
): Array<{ sectionId: string; path: string; score: number }> {
  const catalog = index.catalog();
  const docs = catalog.map((entry) => index.getDocument(entry.knowledgeId));
  const allUnfilteredChunks = docs.flatMap((d) =>
    d.sections.map((section) => {
      const tokens = referenceTokenize(section.text);
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
      return { doc: d, section, counts, length: tokens.length };
    }),
  );
  const average =
    allUnfilteredChunks.length === 0
      ? 1
      : allUnfilteredChunks.reduce((sum, c) => sum + c.length, 0) / allUnfilteredChunks.length || 1;

  const filtered = allUnfilteredChunks.filter(({ doc: d }) => pathFilter?.(d.path, d.knowledgeId) ?? true);
  if (filtered.length === 0) return [];
  const N = filtered.length;
  const queryTokens = referenceTokenize(query);
  const k1 = 1.5;
  const b = 0.75;
  const df = new Map<string, number>();
  for (const token of new Set(queryTokens)) {
    let count = 0;
    for (const item of filtered) if (item.counts.has(token)) count += 1;
    df.set(token, count);
  }

  const scored: Array<{ sectionId: string; path: string; score: number }> = [];
  for (const item of filtered) {
    let score = 0;
    for (const token of queryTokens) {
      const frequency = item.counts.get(token) ?? 0;
      if (frequency === 0) continue;
      const docFreq = df.get(token) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      score += (idf * (frequency * (k1 + 1))) / (frequency + k1 * (1 - b + b * (item.length / average)));
    }
    if (score > 0) {
      scored.push({ sectionId: item.section.sectionId, path: item.doc.path, score });
    }
  }
  return scored.sort((a, z) => z.score - a.score).slice(0, Math.max(0, limit));
}

describe("KnowledgeIndex stat diffing, built-in caching, inverted index, and O(S) outline", () => {
  beforeEach(() => {
    fsSpies.readFilePaths.length = 0;
    fsSpies.readdirPaths.length = 0;
    boundedReadSpies.boundTextByLinesCalls = 0;
  });

  it.each(["loadFile", "reload"] as const)("refreshes a same-size edit with restored mtime via %s", async (method) => {
    const root = await mkdtemp(join(tmpdir(), "knowledge-refresh-"));
    try {
      const file = join(root, "edit.md");
      const stamp = new Date("2024-01-01T00:00:00Z");
      const index = new KnowledgeIndex({ requireMetadata: true });
      await writeFile(file, doc("edit", "oldkeyword"));
      await utimes(file, stamp, stamp);
      await index.loadDirectory(root);
      await writeFile(file, doc("edit", "newkeyword"));
      await utimes(file, stamp, stamp);
      if (method === "loadFile") await index.loadFile(root, file);
      else await index.reload();
      expect(index.search("oldkeyword")).toHaveLength(0);
      expect(index.search("newkeyword")).toHaveLength(1);
      fsSpies.readFilePaths.length = 0;
      await index.reload();
      // Backdated files cannot safely use the stat-only fast path, even if ctime repeats.
      expect(fsSpies.readFilePaths).toHaveLength(1);
      expect(index.search("newkeyword")).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("evicts a removed writable root, restores built-ins and detects recreation", async () => {
    const base = await mkdtemp(join(tmpdir(), "knowledge-root-"));
    const user = join(base, "user");
    const builtin = join(base, "builtin");
    try {
      await mkdir(user);
      await mkdir(builtin);
      await writeFile(join(builtin, "rules.md"), doc("rules", "builtinword"));
      await writeFile(join(user, "custom.md"), doc("rules", "customword"));
      await writeFile(join(user, "broken.md"), "missing metadata");
      const index = new KnowledgeIndex({ requireMetadata: true });
      await index.loadDirectory(builtin, { readOnly: true });
      await index.loadDirectory(user);
      expect(index.search("customword")).toHaveLength(1);
      expect(index.diagnostics()).toHaveLength(2);
      await rm(user, { recursive: true });
      await index.reload(user);
      expect(index.search("customword")).toHaveLength(0);
      expect(index.search("builtinword")).toHaveLength(1);
      expect(index.diagnostics()).toEqual([]);
      await mkdir(user);
      await writeFile(join(user, "new.md"), doc("new", "recreatedword"));
      await index.reload();
      expect(index.search("recreatedword")).toHaveLength(1);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("skips readFile on unchanged writable files and skips directory walks on readOnly roots during reload", async () => {
    const base = await mkdtemp(join(tmpdir(), "knowledge-stat-diff-"));
    const builtin = join(base, "builtin");
    const user = join(base, "user");
    try {
      await mkdir(join(builtin, "doc"), { recursive: true });
      await mkdir(join(user, "doc"), { recursive: true });
      const builtinReal = await realpath(builtin);
      const userReal = await realpath(user);
      await writeFile(join(builtin, "doc", "rules.md"), doc("sql-rules", "# Rules\n\nUse COUNT(DISTINCT id).", "method"), "utf8");
      await writeFile(join(user, "doc", "sales.md"), doc("sales-def", "# Sales\n\nGross revenue definition."), "utf8");
      await writeFile(join(user, "doc", "missing.md"), "# Missing frontmatter only", "utf8");

      const index = new KnowledgeIndex({ requireMetadata: true });
      await index.loadDirectory(builtin, { readOnly: true });
      await index.loadDirectory(user);
      expect(index.catalog()).toHaveLength(2);
      expect(index.diagnostics()).toEqual([expect.objectContaining({ code: "missing_metadata", path: "doc/missing.md" })]);

      // Reset counters before unchanged reload
      fsSpies.readFilePaths.length = 0;
      fsSpies.readdirPaths.length = 0;

      await index.reload();

      // Zero readFile calls for unchanged valid AND unchanged invalid (missing_metadata) files
      expect(fsSpies.readFilePaths).toEqual([]);
      // An explicit refresh must read even when the directory scan can reuse the stamp.
      await index.loadFile(user, join(user, "doc", "sales.md"));
      expect(fsSpies.readFilePaths).toHaveLength(1);
      // Zero directory walks under the readOnly built-in root
      expect(fsSpies.readdirPaths.some((p) => p.startsWith(builtinReal))).toBe(false);
      // Writable root was walked, and diagnostics are preserved
      expect(fsSpies.readdirPaths.some((p) => p.startsWith(userReal))).toBe(true);
      expect(index.diagnostics()).toEqual([expect.objectContaining({ code: "missing_metadata", path: "doc/missing.md" })]);

      // Fix the invalid file -> only that file is read and diagnostic clears
      fsSpies.readFilePaths.length = 0;
      const fixedPath = join(user, "doc", "missing.md");
      await writeFile(fixedPath, doc("fixed-doc", "# Fixed\n\nNow valid content."), "utf8");
      await index.reload();
      expect(fsSpies.readFilePaths).toHaveLength(1);
      expect(fsSpies.readFilePaths[0]).toContain("missing.md");
      expect(index.diagnostics()).toEqual([]);
      expect(index.search("valid")).toHaveLength(1);

      // Break it again and delete it -> diagnostic clears on deletion
      await writeFile(fixedPath, "# Broken again", "utf8");
      await index.reload();
      expect(index.diagnostics()).toEqual([expect.objectContaining({ code: "missing_metadata", path: "doc/missing.md" })]);
      await rm(fixedPath);
      await index.reload();
      expect(index.diagnostics()).toEqual([]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("updates inverted index, averageLength totals, and restores cached built-in docs on path or knowledgeId override deletion", async () => {
    const base = await mkdtemp(join(tmpdir(), "knowledge-override-restore-"));
    const builtin = join(base, "builtin");
    const user = join(base, "user");
    try {
      await mkdir(join(builtin, "doc"), { recursive: true });
      await mkdir(join(user, "doc"), { recursive: true });
      await writeFile(join(builtin, "doc", "rules.md"), doc("sql-rules", "# Rules\n\nbuiltinrulesalpha", "method"), "utf8");
      await writeFile(join(builtin, "doc", "guide.md"), doc("sql-guide", "# Guide\n\nbuiltinguidebeta", "method"), "utf8");
      const builtinReal = await realpath(builtin);

      const index = new KnowledgeIndex({ requireMetadata: true });
      await index.loadDirectory(builtin, { readOnly: true });
      await index.loadDirectory(user);

      // Override by same path AND override by same knowledgeId at a different path
      await writeFile(join(user, "doc", "rules.md"), doc("sql-rules", "# Custom Rules\n\ncustompathgamma", "method"), "utf8");
      await writeFile(join(user, "doc", "custom-guide.md"), doc("sql-guide", "# Custom Guide\n\ncustomiddelta", "method"), "utf8");
      await index.reload();

      expect(index.search("builtinrulesalpha")).toHaveLength(0);
      expect(index.search("custompathgamma")).toHaveLength(1);
      expect(index.search("builtinguidebeta")).toHaveLength(0);
      expect(index.search("customiddelta")).toHaveLength(1);
      expect(index.diagnostics()).toHaveLength(2);

      // Edit custom file -> old token disappears, new token appears
      const customPath = join(user, "doc", "rules.md");
      await writeFile(customPath, doc("sql-rules", "# Updated Rules\n\nupdatedepsilon", "method"), "utf8");
      const future = new Date(Date.now() + 2000);
      await utimes(customPath, future, future);
      await index.reload();
      expect(index.search("custompathgamma")).toHaveLength(0);
      expect(index.search("updatedepsilon")).toHaveLength(1);

      // Delete both overrides -> built-ins restore from memory without walking builtin root
      await rm(join(user, "doc", "rules.md"));
      await rm(join(user, "doc", "custom-guide.md"));
      fsSpies.readdirPaths.length = 0;
      fsSpies.readFilePaths.length = 0;

      await index.reload();

      expect(fsSpies.readdirPaths.some((p) => p.startsWith(builtinReal))).toBe(false);
      expect(fsSpies.readFilePaths.some((p) => p.startsWith(builtinReal))).toBe(false);
      expect(index.diagnostics()).toEqual([]);
      expect(index.search("builtinrulesalpha")).toHaveLength(1);
      expect(index.search("builtinguidebeta")).toHaveLength(1);
      expect(index.search("updatedepsilon")).toHaveLength(0);
      expect(index.search("customiddelta")).toHaveLength(0);
      expect(index.locate("doc/rules.md")).toMatchObject({ readOnly: true });
      expect(index.locate("doc/guide.md")).toMatchObject({ readOnly: true });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("matches baseline BM25 scores and rankings for ASCII, CJK, repeated-token, and pathFilter queries, and calls boundTextByLines at most limit times", async () => {
    const root = await mkdtemp(join(tmpdir(), "knowledge-bm25-parity-"));
    try {
      await mkdir(join(root, "sales"), { recursive: true });
      await mkdir(join(root, "ops"), { recursive: true });

      for (let i = 0; i < 20; i++) {
        const folder = i % 2 === 0 ? "sales" : "ops";
        await writeFile(
          join(root, folder, `doc-${i}.md`),
          doc(
            `doc-${i}`,
            [
              `# 指标口径 ${i}`,
              "",
              `批发业销售额 统计口径 revenue ${"revenue ".repeat((i % 4) + 1)}${"pad ".repeat(i)}warehouse${i}.`,
              "",
              `## 细则 ${i}`,
              "",
              `订单金额 有效订单 ${i % 3 === 0 ? "批发业销售额 特殊口径" : "常规分析"} ${"filler ".repeat(i)}metric${i}.`,
            ].join("\n"),
          ),
          "utf8",
        );
      }

      const index = new KnowledgeIndex({ requireMetadata: true });
      await index.loadDirectory(root);

      const cases: Array<{
        query: string;
        limit: number;
        filter?: (relativePath: string, knowledgeId: string) => boolean;
      }> = [
        { query: "revenue warehouse", limit: 5 },
        { query: "批发业 销售额 口径", limit: 4 },
        { query: "revenue revenue 销售额", limit: 3 },
        { query: "批发业销售额 revenue", limit: 5, filter: (p) => p.startsWith("sales/") },
        { query: "有效订单", limit: 2, filter: (_, id) => id === "doc-3" || id === "doc-6" || id === "doc-9" },
        { query: "nonexistent_token_xyz", limit: 5 },
      ];

      for (const testCase of cases) {
        boundedReadSpies.boundTextByLinesCalls = 0;
        const actual: KnowledgeHit[] = index.search(testCase.query, testCase.limit, testCase.filter);
        const expected = referenceSearch(index, testCase.query, testCase.limit, testCase.filter);

        expect(boundedReadSpies.boundTextByLinesCalls).toBeLessThanOrEqual(testCase.limit);
        expect(boundedReadSpies.boundTextByLinesCalls).toBe(actual.length);
        expect(actual).toHaveLength(expected.length);
        for (let i = 0; i < expected.length; i++) {
          expect(actual[i]!.sectionId).toBe(expected[i]!.sectionId);
          expect(actual[i]!.path).toBe(expected[i]!.path);
          expect(actual[i]!.score).toBeCloseTo(expected[i]!.score, 12);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns byte-identical section_required responses in O(S) across section budget boundaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "knowledge-outline-"));
    try {
      const sections: string[] = [];
      for (let i = 0; i < 200; i++) {
        sections.push(
          `## Section ${i}: 业务指标定义 "quoted" & 路径\\测试 ${i}`,
          "",
          `Line A of section ${i}`,
          `Line B of section ${i}`,
          "",
        );
      }
      await writeFile(
        join(root, "large.md"),
        doc("large-doc", ["# Top", "", ...sections].join("\n")),
        "utf8",
      );

      const index = new KnowledgeIndex({ requireMetadata: true });
      await index.loadDirectory(root);
      const actual = index.read({ knowledgeId: "large-doc" });
      expect(actual.mode).toBe("section_required");
      if (actual.mode !== "section_required") return;

      // Compute reference payload using the exact baseline full-JSON-serialization loop
      const fullDoc = index.getDocument("large-doc");
      const allSections = fullDoc.sections.map(({ sectionId, title, startLine, endLine }) => ({
        sectionId,
        title,
        startLine,
        endLine,
      }));
      const expectedSections: typeof allSections = [];
      const message = `Knowledge document ${fullDoc.knowledgeId} has ${fullDoc.lineCount} lines; use search_knowledge or a sectionId instead of requesting the full document.`;
      for (const section of allSections) {
        const candidate = [...expectedSections, section];
        const payload = {
          mode: "section_required",
          knowledgeId: fullDoc.knowledgeId,
          name: fullDoc.name,
          lineCount: fullDoc.lineCount,
          sections: candidate,
          omittedSectionCount: allSections.length - candidate.length,
          message,
        };
        if (Buffer.byteLength(JSON.stringify(payload), "utf8") > 16 * 1024) break;
        expectedSections.push(section);
      }
      const expected = {
        mode: "section_required",
        knowledgeId: fullDoc.knowledgeId,
        name: fullDoc.name,
        lineCount: fullDoc.lineCount,
        sections: expectedSections,
        omittedSectionCount: allSections.length - expectedSections.length,
        message,
      };

      expect(actual.omittedSectionCount).toBeGreaterThan(0);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
      expect(Buffer.byteLength(JSON.stringify(actual), "utf8")).toBeLessThanOrEqual(16 * 1024);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
