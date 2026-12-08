import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * FL2: a release stays a draft until every installer and SHA256SUMS is up, then the last job, `publish`, makes it
 * public and the latest. Until then /releases/latest still answers with the previous complete release, so
 * docs/install.sh and CI's "Help and dry run" never see an empty one.
 *
 * No YAML parser is in the root node_modules, so release.yml is read as text, one job at a time. Whole-line comments
 * are dropped first: they explain, they don't run.
 */
const root = resolve(__dirname, "..");
const release = readFileSync(resolve(root, ".github/workflows/release.yml"), "utf8")
  .split("\n")
  .filter((l) => !/^\s*#/.test(l))
  .join("\n");

/** Each job under `jobs:`, by name, as its text from its header to the next job. */
function jobs(): Map<string, string> {
  const lines = release.split("\n");
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const out = new Map<string, string>();
  let name = "";
  let body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const header = l.match(/^ {2}([\w-]+):\s*$/);
    if (header || /^\S/.test(l)) {
      if (name) out.set(name, body.join("\n"));
      name = header ? header[1] : "";
      body = [];
      if (!header) break;
    }
    body.push(l);
  }
  if (name) out.set(name, body.join("\n"));
  return out;
}

function job(name: string): string {
  const text = jobs().get(name);
  expect(text, `release.yml has no job "${name}"`).toBeDefined();
  return text ?? "";
}

/** The items of a job's `steps:` list, each as its text. */
function steps(jobText: string): string[] {
  const lines = jobText.split("\n");
  const at = lines.findIndex((l) => /^\s+steps:\s*$/.test(l));
  if (at < 0) return [];
  const first = lines.slice(at + 1).find((l) => /^\s*- /.test(l));
  if (!first) return [];
  const indent = first.match(/^\s*/)?.[0].length ?? 0;
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const lead = l.trim() === "" ? Infinity : (l.match(/^\s*/)?.[0].length ?? 0);
    if (lead < indent) break;
    if (lead === indent && l.trimStart().startsWith("- ")) out.push(l);
    else if (out.length) out[out.length - 1] += "\n" + l;
  }
  return out;
}

/** A step's `run:` value, inline or as a block, trimmed. */
function run(step: string): string {
  const lines = step.split("\n");
  const at = lines.findIndex((l) => /^\s*(- )?run:/.test(l));
  if (at < 0) return "";
  const inline = lines[at].replace(/^\s*(- )?run:\s*/, "");
  if (!/^[|>][-+]?\s*$/.test(inline)) return inline.trim();
  const block = lines.slice(at + 1);
  const indent = block.find((l) => l.trim())?.match(/^\s*/)?.[0].length ?? 0;
  const body: string[] = [];
  for (const l of block) {
    if (l.trim() && (l.match(/^\s*/)?.[0].length ?? 0) < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n").trim();
}

/** A job's `needs:`, as a list, from `needs: x`, `needs: [x, y]` or a block list. */
function needs(jobText: string): string[] {
  const lines = jobText.split("\n");
  const at = lines.findIndex((l) => /^ {4}needs:/.test(l));
  if (at < 0) return [];
  const value = lines[at].replace(/^ {4}needs:\s*/, "").trim();
  const items = value
    ? value.replace(/^\[|\]$/g, "").split(",")
    : lines.slice(at + 1).map((l) => l.match(/^\s+- (.*)$/)?.[1] ?? null).filter((v): v is string => v !== null);
  return items.map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

/** Anything that would make the release public: `draft: false`, `draft=false`, `--draft false`, `"draft": false`. */
const PUBLISHES = /draft["']?\s*[:=]\s*["']?false|--draft\s+false/i;

const PUBLISH_COMMAND = 'gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false --latest';

describe("FL2: a release goes public with its installers", () => {
  it("fl2_release_starts_as_draft", () => {
    const step = steps(job("create-release")).find((s) => /^\s*- name: Create GitHub Release\s*$/m.test(s)) ?? "";
    expect(step, 'no "Create GitHub Release" step').not.toBe("");
    expect(step).toMatch(/^\s+draft:\s*true\s*(#.*)?$/m);
    expect(step).not.toMatch(PUBLISHES);

    const others = [...jobs()].filter(([name]) => name !== "publish");
    expect(others.length).toBeGreaterThan(0);
    for (const [name, text] of others) {
      expect(text, `job "${name}" makes the release public before publish`).not.toMatch(PUBLISHES);
    }
  });

  it("fl2_publish_after_checksums", () => {
    const publish = job("publish");
    expect(needs(publish)).toEqual(["checksums"]);

    const all = steps(publish);
    expect(all).toHaveLength(1);
    expect(run(all[0])).toBe(PUBLISH_COMMAND);
    expect(publish).toMatch(/^\s+GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}\s*$/m);
  });

  it("fl2_publish_skipped_on_failure", () => {
    for (const name of ["checksums", "publish"]) {
      const text = job(name);
      expect(text, `job "${name}" has an if:`).not.toMatch(/^\s*(- )?if:/m);
      expect(text, `job "${name}" runs after a failure`).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
      // The story's default: a failed checksums step must skip publish too.
      expect(text, `job "${name}" may fail without failing`).not.toMatch(/continue-on-error/);
    }
    expect(needs(job("checksums"))).toEqual(["build"]);
  });

  it("fl2_uploads_by_tag", () => {
    // Joined across `\` continuations, so each command is one line.
    const commands = release.replace(/\\\n\s*/g, " ").match(/gh release (upload|download)\b[^\n]*/g) ?? [];
    expect(commands.filter((c) => c.startsWith("gh release upload")).length).toBeGreaterThan(0);
    expect(commands.filter((c) => c.startsWith("gh release download")).length).toBeGreaterThan(0);
    for (const c of commands) {
      expect(c).toMatch(/^gh release (upload|download) "\$RELEASE_TAG"(\s|$)/);
      expect(c).not.toMatch(/latest|release_id|releases\/\d/);
    }
  });
});
