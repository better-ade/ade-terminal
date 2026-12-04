import { describe, expect, it } from "vitest";
import { parseDiff, repoName, PR_COMMANDS } from "../pullRequests";
import { formatPrompt, type LineComment } from "../linePrompt";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1..2 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -40,4 +40,5 @@ function f() {",
  " keep 40",
  "-old 41",
  "+new 41",
  "+new 42",
  " keep 43",
  "diff --git a/gone.md b/gone.md",
  "deleted file mode 100644",
  "--- a/gone.md",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-x",
  "-y",
  "diff --git a/logo.png b/logo.png",
  "Binary files a/logo.png and b/logo.png differ",
  "",
].join("\n");

describe("pr1_opens_dialog: a PR's diff, per file", () => {
  it("pr1_opens_dialog: splits by file, keeping each hunk's lines, with the new file's line numbers", () => {
    const files = parseDiff(DIFF);
    expect([...files.keys()]).toEqual(["src/a.ts", "gone.md", "logo.png"]);
    const a = files.get("src/a.ts")!;
    expect(a.text.split("\n")).toEqual(["@@ -40,4 +40,5 @@ function f() {", " keep 40", "-old 41", "+new 41", "+new 42", " keep 43"]);
    // Gutter: new line numbers for kept and added lines; a removed line shows its old number.
    expect(a.lines.map((l) => l.label)).toEqual(["", "40", "−41", "41", "42", "43"]);
    // A comment's range: the new file's lines (a removed line, and the hunk head, at the next new line).
    expect(a.lines.map((l) => l.at)).toEqual([40, 40, 41, 41, 42, 43]);
    expect(files.get("gone.md")!.lines.map((l) => l.at)).toEqual([1, 1, 1]);
    expect(files.get("logo.png")!.text).toBe("Binary file, not shown");
  });

  it("pr1_opens_dialog: an empty diff has no files", () => {
    expect(parseDiff("").size).toBe(0);
  });
});

describe("pr1_prompt_format: a comment on a PR's diff names the PR", () => {
  it("pr1_prompt_format: PR #97 (stats-arena) path:41-48, whatever withRepo says", () => {
    const c: LineComment = { root: "/r", path: "src/a.ts", repo: "stats-arena", start: 41, end: 48, lines: ["+x"], text: "why?", pr: 97 };
    expect(formatPrompt([c], false)).toBe("PR #97 (stats-arena) src/a.ts:41-48\n> +x\nComment: why?");
    expect(formatPrompt([c], true)).toBe("PR #97 (stats-arena) src/a.ts:41-48\n> +x\nComment: why?");
    // A trail comment is unchanged.
    expect(formatPrompt([{ ...c, pr: undefined }], true)).toBe("stats-arena: src/a.ts:41-48\n> +x\nComment: why?");
  });

  it("pr1_prompt_format: the repository's name is the GitHub name's last part", () => {
    expect(repoName("ardata-tech/stats-arena")).toBe("stats-arena");
  });
});

describe("pr1_read_only: the frontend knows only the three read commands", () => {
  it("pr1_read_only: pr_list, pr_view, pr_diff", () => {
    expect([...PR_COMMANDS]).toEqual(["pr_list", "pr_view", "pr_diff"]);
  });
});
