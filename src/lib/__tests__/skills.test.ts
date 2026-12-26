import { beforeEach, describe, expect, it, vi } from "vitest";

// Story: skills in the command palette. The disk is a map of SKILL.md texts
// and a map of folder listings.
const disk = vi.hoisted(() => ({
  dirs: {} as Record<string, { name: string; is_dir: boolean }[]>,
  files: {} as Record<string, string>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { path: string }) => {
    if (command === "list_directory") {
      const list = disk.dirs[args.path];
      if (!list) throw new Error("no such folder");
      return list;
    }
    if (command === "read_text_head") {
      const text = disk.files[args.path];
      if (text === undefined) throw new Error("unreadable");
      return { text, size: text.length, truncated: false, binary: false, lossy: false };
    }
    if (command === "project_root") return "/code/shop";
    throw new Error(`unexpected command: ${command}`);
  }),
}));

import { listSkills, parseSkill } from "../skills";
import { withSkillCommand } from "../scratchpadAppend";

const HOME = "~/.claude/skills";
const PROJ = "/code/shop/.claude/skills";
const add = (dir: string, name: string, text: string | undefined, is_dir = true) => {
  (disk.dirs[dir] ??= []).push({ name, is_dir });
  if (text !== undefined) disk.files[`${dir}/${name}/SKILL.md`] = text;
};
const md = (description: string, extra = "") => `---\nname: x\ndescription: ${description}\n${extra}---\nbody\n`;

beforeEach(() => {
  disk.dirs = {};
  disk.files = {};
});

describe("skills", () => {
  it("sk_lists_personal_and_project", async () => {
    add(HOME, "a", md("does a"));
    add(PROJ, "b", md("does b"));
    expect(await listSkills("/code/shop/src")).toEqual([
      { name: "a", description: "does a" },
      { name: "b", description: "does b" },
    ]);
  });

  it("sk_lists_symlinked_entries", async () => {
    add(HOME, "linked", md("via a link"), false);
    add(HOME, "broken", undefined, false);
    add(HOME, "README.md", undefined, false);
    expect(await listSkills(null)).toEqual([{ name: "linked", description: "via a link" }]);
  });

  it.each([
    ["plain", md("Does a thing: well"), "Does a thing: well"],
    ["plain over two lines", md("Does a\n  thing"), "Does a thing"],
    ["double quoted", md('"Say \\"hi\\""'), 'Say "hi"'],
    ["single quoted", md("'It''s here'"), "It's here"],
    ["folded block", md(">\n  one\n  two"), "one two"],
    ["literal block", md("|-\n  one\n\n  two"), "one two"],
    ["CRLF and a BOM", "\uFEFF---\r\ndescription: win\r\n---\r\n", "win"],
    ["no frontmatter", "# Title\ndescription: not this\n", undefined],
    ["an empty description", md(""), undefined],
    ["an unclosed frontmatter", "---\ndescription: not this\n", undefined],
  ])("sk_reads_frontmatter: %s", (_, text, description) => {
    expect(parseSkill(text).description).toBe(description);
  });

  it("sk_filters_and_dedupes", async () => {
    add(HOME, ".trash", md("hidden"));
    add(HOME, "has space", md("bad name"));
    add(HOME, "a;rm", md("bad name"));
    add(HOME, "internal", md("not offered", "user-invocable: false\n"));
    add(HOME, "same", md("mine"));
    add(HOME, "plugin:ok_1-2", md("fine", "user-invocable: true\n"));
    add(PROJ, "same", md("the project's"));
    add(PROJ, "internal", md("the personal one wins, and it is hidden"));
    expect(await listSkills("/code/shop")).toEqual([
      { name: "plugin:ok_1-2", description: "fine" },
      { name: "same", description: "mine" },
    ]);
  });

  it("sk_missing_folders_show_nothing", async () => {
    expect(await listSkills("/code/shop")).toEqual([]);
    add(HOME, "a", md("does a"));
    expect(await listSkills(null)).toEqual([{ name: "a", description: "does a" }]);
  });
});

describe("sk_pick_keeps_the_draft", () => {
  it.each([
    ["", "/a "],
    ["fix the bug", "/a fix the bug"],
    ["/old fix the bug", "/a fix the bug"],
    ["/old", "/a "],
    ["/plugin:old-1\nsecond line", "/a second line"],
    ["/tmp/x.log is empty", "/a /tmp/x.log is empty"],
    ["/x.log", "/a /x.log"],
    ["see /old", "/a see /old"],
  ])("%j becomes %j", (draft, expected) => {
    expect(withSkillCommand(draft, "a")).toBe(expected);
  });
});
