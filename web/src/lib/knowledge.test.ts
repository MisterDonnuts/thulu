import { describe, expect, it } from "vitest";
import {
  docFieldsHTML,
  docPath,
  docRowsHTML,
  docSkillName,
  knowledgeBase,
  rulesCount,
  validDocName,
  type KnowledgeView,
} from "./knowledge";

const view = (docs: KnowledgeView["docs"]): KnowledgeView => ({
  rules: "",
  rules_max: 4000,
  docs,
  slug: "web",
  limits: { doc_bytes: 16384, description: 200, docs: 30 },
});

describe("knowledge", () => {
  it("accepts the names the daemon accepts", () => {
    expect(validDocName("seed-db")).toBe(true);
    expect(validDocName("a".repeat(34))).toBe(true);
    expect(validDocName("a".repeat(35))).toBe(false);
    expect(validDocName("-seed")).toBe(false);
    expect(validDocName("Seed")).toBe(false);
    expect(validDocName("seed db")).toBe(false);
  });

  it("builds the paths and the skill name agents see", () => {
    expect(docPath("seed-db")).toBe("docs/seed-db.md");
    expect(docSkillName("web", "seed-db")).toBe("project-web-seed-db");
    expect(knowledgeBase("p/1")).toBe("/projects/p%2F1/knowledge");
  });

  it("counts characters, not bytes, and flags the overflow", () => {
    expect(rulesCount("ñandú", 5).over).toBe(false);
    expect(rulesCount("  abcdef \n", 5).over).toBe(true);
  });

  it("lists each document with its skill name", () => {
    const html = docRowsHTML(
      view([{ name: "seed-db", description: "Before tests <db>", body: "x" }]),
    );
    expect(html).toContain('data-doc="seed-db"');
    expect(html).toContain("project-web-seed-db");
    expect(html).toContain("Before tests &lt;db&gt;");
  });

  it("shows an empty state with no documents", () => {
    expect(docRowsHTML(view([]))).toContain("empty");
  });

  it("asks for a name only when creating", () => {
    expect(docFieldsHTML(null, 200)).toContain('id="kn-doc-name"');
    const edit = docFieldsHTML({ name: "seed-db", description: 'say "hi"', body: "" }, 200);
    expect(edit).not.toContain('id="kn-doc-name"');
    expect(edit).toContain('value="say &quot;hi&quot;"');
    expect(edit).toContain('maxlength="200"');
  });
});
