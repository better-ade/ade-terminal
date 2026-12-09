import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * CI1: docs/install.sh signs its api.github.com calls when ADE_INSTALL_GITHUB_TOKEN is set (CI's installer job sets
 * it), so a shared runner's address is not refused for rate. The header reaches curl on stdin (`-H @-`), never in its
 * argv, and the token goes to the API only. GITHUB_TOKEN alone changes nothing.
 *
 * The fake curl follows scripts/linuxArm64.test.ts, and also records each call's argv, stdin and URL. No network.
 */
const root = resolve(__dirname, "..");
const script = resolve(root, "docs/install.sh");

// Fake values. Neither is a real token.
const TOKEN = "ci1-fake-installer-token-0123456789";
const OTHER = "ci1-fake-shell-github-token-9876543210";

const assets = ["Better.Terminal_9.9.9_amd64.AppImage", "Better.Terminal_9.9.9_amd64.deb"];

interface Call {
  argv: string[];
  stdin: string;
  url: string;
}
interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: Call[];
}

/**
 * Runs install.sh on a faked Linux x86_64. The fake API answers `latest` and `tags/v9.9.9`, and 404s any other tag;
 * with `apiDown` it cannot be reached at all. Downloads copy the named file.
 */
function install(token: { ade?: string; github?: string }, args: string[], opts: { apiDown?: boolean } = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), "ci1-"));
  try {
    const bin = join(dir, "bin");
    const files = join(dir, "files");
    const calls = join(dir, "calls");
    mkdirSync(bin);
    mkdirSync(files);
    mkdirSync(calls);
    const base = "https://example.test/download/v9.9.9/";
    const sums = assets.map((a) => {
      writeFileSync(join(files, a), `bytes of ${a}`);
      return `${createHash("sha256").update(`bytes of ${a}`).digest("hex")}  ${a}`;
    });
    writeFileSync(join(files, "SHA256SUMS"), sums.join("\n") + "\n");
    writeFileSync(
      join(files, "meta.json"),
      JSON.stringify({
        tag_name: "v9.9.9",
        assets: [...assets, "SHA256SUMS"].map((a) => ({ browser_download_url: base + a })),
      }),
    );
    if (opts.apiDown) writeFileSync(join(files, "api-down"), "");
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    };
    write("uname", `#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac\n`);
    // curl: records argv (one per line), stdin and the URL in calls/NNN/, then answers like linuxArm64.test.ts.
    write(
      "curl",
      [
        "#!/bin/sh",
        `d="${calls}/$(printf '%03d' "$(ls "${calls}" | wc -l | tr -d ' ')")"`,
        `mkdir "$d"`,
        `printf '%s\\n' "$@" > "$d/argv"`,
        `cat > "$d/stdin"`,
        `out=""; url=""`,
        `while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -H) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done`,
        `printf '%s' "$url" > "$d/url"`,
        `nope() { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }`,
        `case "$url" in`,
        `  *api.github.com*)`,
        `    [ -e "${files}/api-down" ] && { echo "curl: (6) Could not resolve host: api.github.com" >&2; exit 6; }`,
        `    case "$url" in */latest|*/tags/v9.9.9) cat "${files}/meta.json" ;; *) nope ;; esac ;;`,
        `  *) f="${files}/$(basename "$url")"; [ -e "$f" ] || nope`,
        `     if [ -n "$out" ]; then cp "$f" "$out"; else cat "$f"; fi ;;`,
        `esac`,
        "",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: dir };
    delete env.ADE_INSTALL_GITHUB_TOKEN;
    delete env.GITHUB_TOKEN;
    if (token.ade !== undefined) env.ADE_INSTALL_GITHUB_TOKEN = token.ade;
    if (token.github !== undefined) env.GITHUB_TOKEN = token.github;
    const r = spawnSync("bash", [script, ...args], { env, encoding: "utf8", input: "" });
    const recorded = readdirSync(calls)
      .sort()
      .map((n) => ({
        argv: readFileSync(join(calls, n, "argv"), "utf8").replace(/\n$/, "").split("\n"),
        stdin: readFileSync(join(calls, n, "stdin"), "utf8"),
        url: readFileSync(join(calls, n, "url"), "utf8"),
      }));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: recorded };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const API = "https://api.github.com/repos/better-ade/ade-terminal/releases";
const isApi = (c: Call) => c.url.startsWith("https://api.github.com/");

/** The header on stdin, through `-H @-`, and the token in no argument. */
function expectSigned(c: Call) {
  expect(c.stdin, c.url).toBe(`Authorization: Bearer ${TOKEN}\n`);
  expect(c.argv[c.argv.indexOf("-H") + 1], c.url).toBe("@-");
  expect(c.argv.filter((a) => a.includes(TOKEN)), c.url).toEqual([]);
}

/** No header, nothing on stdin, and no token anywhere in the call. */
function expectUnsigned(c: Call) {
  expect(c.argv, c.url).not.toContain("-H");
  expect(c.stdin, c.url).toBe("");
  expect(c.argv.filter((a) => a.includes(TOKEN) || a.includes(OTHER)), c.url).toEqual([]);
}

describe("CI1: the installer signs its API calls", () => {
  it("ci1_token_signs_api_calls: latest, a tag, and the latest fallback after a missing tag are signed on stdin", () => {
    const latest = install({ ade: TOKEN }, ["--dry-run"]);
    expect(latest.status).toBe(0);
    expect(latest.calls.filter(isApi).map((c) => c.url)).toEqual([`${API}/latest`]);

    const tagged = install({ ade: TOKEN }, ["--dry-run", "--version", "v9.9.9"]);
    expect(tagged.status).toBe(0);
    expect(tagged.calls.filter(isApi).map((c) => c.url)).toEqual([`${API}/tags/v9.9.9`]);

    const missing = install({ ade: TOKEN }, ["--dry-run", "--version", "v0.0.0-nope"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("no release tagged v0.0.0-nope");
    expect(missing.calls.map((c) => c.url)).toEqual([`${API}/tags/v0.0.0-nope`, `${API}/latest`]);

    for (const c of [...latest.calls, ...tagged.calls, ...missing.calls].filter(isApi)) expectSigned(c);
  });

  it("ci1_token_stays_with_the_api: assets and SHA256SUMS are unsigned, and no output carries the token", () => {
    const dry = install({ ade: TOKEN }, ["--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("nothing was changed");
    // the token is in play: this same run signed its API call
    expect(dry.calls.filter(isApi).map((c) => c.stdin)).toEqual([`Authorization: Bearer ${TOKEN}\n`]);
    const downloads = dry.calls.filter((c) => !isApi(c));
    expect(downloads.map((c) => c.url)).toEqual([
      "https://example.test/download/v9.9.9/Better.Terminal_9.9.9_amd64.AppImage",
      "https://example.test/download/v9.9.9/SHA256SUMS",
    ]);
    for (const c of downloads) expectUnsigned(c);

    const missing = install({ ade: TOKEN }, ["--dry-run", "--version", "v0.0.0-nope"]);
    const down = install({ ade: TOKEN }, ["--dry-run"], { apiDown: true });
    expect(missing.status).toBe(1);
    expect(down.status).toBe(1);
    expect(down.stderr).toContain("could not reach the GitHub release API");
    for (const r of [dry, missing, down]) {
      expect(r.stdout).not.toContain(TOKEN);
      expect(r.stderr).not.toContain(TOKEN);
    }
  });

  it("ci1_no_token_no_header: without ADE_INSTALL_GITHUB_TOKEN (GITHUB_TOKEN set) no call is signed, output as today", () => {
    const bold = (s: string) => `\u001b[1m${s}\u001b[0m\n`;
    const info = (s: string) => `  ${s}\n`;
    const die = (s: string) => `  \u001b[31m${s}\u001b[0m\n`;
    const head = bold("ADE installer") + info("platform: Linux (AppImage)");

    const dry = install({ github: OTHER }, ["--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toBe(
      head +
        info("version:  v9.9.9") +
        bold("Downloading") +
        info("Better.Terminal_9.9.9_amd64.AppImage") +
        bold("Verifying") +
        info("sha256 matches") +
        bold("Dry run") +
        info("would install Better.Terminal_9.9.9_amd64.AppImage (v9.9.9) for Linux (AppImage)") +
        info("nothing was changed"),
    );
    expect(dry.stderr).toBe("");
    expect(dry.calls.map((c) => c.url)).toEqual([
      `${API}/latest`,
      "https://example.test/download/v9.9.9/Better.Terminal_9.9.9_amd64.AppImage",
      "https://example.test/download/v9.9.9/SHA256SUMS",
    ]);

    const missing = install({ github: OTHER }, ["--dry-run", "--version", "v0.0.0-nope"]);
    expect([missing.status, missing.stdout, missing.stderr]).toEqual([
      1,
      head,
      die("no release tagged v0.0.0-nope. See https://github.com/better-ade/ade-terminal/releases"),
    ]);
    expect(missing.calls.map((c) => c.url)).toEqual([`${API}/tags/v0.0.0-nope`, `${API}/latest`]);

    const down = install({ github: OTHER }, ["--dry-run"], { apiDown: true });
    expect([down.status, down.stdout, down.stderr]).toEqual([
      1,
      head,
      die(
        "could not reach the GitHub release API. Check your connection, or download from https://github.com/better-ade/ade-terminal/releases/latest",
      ),
    ]);

    // an empty ADE_INSTALL_GITHUB_TOKEN is the same as none
    const empty = install({ ade: "", github: OTHER }, ["--dry-run"]);
    expect(empty.stdout).toBe(dry.stdout);

    for (const c of [...dry.calls, ...missing.calls, ...down.calls, ...empty.calls]) expectUnsigned(c);
  });
});

/**
 * ci.yml is read as text, one job at a time, as in scripts/releaseDraft.test.ts (no YAML parser in the root
 * node_modules). Whole-line comments are dropped first.
 */
const ci = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8")
  .split("\n")
  .filter((l) => !/^\s*#/.test(l))
  .join("\n");

/** The text before `jobs:`, and each job under it by name. */
function workflow(): { top: string; jobs: Map<string, string> } {
  const lines = ci.split("\n");
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const jobs = new Map<string, string>();
  let name = "";
  let body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const header = l.match(/^ {2}([\w-]+):\s*$/);
    if (header || /^\S/.test(l)) {
      if (name) jobs.set(name, body.join("\n"));
      name = header ? header[1] : "";
      body = [];
      if (!header) break;
    }
    body.push(l);
  }
  if (name) jobs.set(name, body.join("\n"));
  return { top: lines.slice(0, start).join("\n"), jobs };
}

/** The lines of a job's own `env:` (four spaces in), not a step's. */
function jobEnv(job: string): string[] {
  const lines = job.split("\n");
  const at = lines.findIndex((l) => /^ {4}env:\s*$/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() === "") continue;
    if (!/^ {6}/.test(l)) break;
    out.push(l.trim());
  }
  return out;
}

describe("CI1: CI passes the token to the installer job only", () => {
  it("ci1_ci_job_passes_the_token: installer-linux sets it to github.token, no other job does, permissions stay read", () => {
    const { top, jobs } = workflow();
    const installer = jobs.get("installer-linux") ?? "";
    expect(installer, "ci.yml has no installer-linux job").not.toBe("");
    expect(jobEnv(installer)).toContain("ADE_INSTALL_GITHUB_TOKEN: ${{ github.token }}");
    // set once in the whole workflow: not at the top, not in a step, not in any other job
    expect(ci.match(/ADE_INSTALL_GITHUB_TOKEN/g)?.length).toBe(1);
    expect(top).not.toContain("ADE_INSTALL_GITHUB_TOKEN");
    for (const [name, text] of jobs) {
      if (name !== "installer-linux") expect(text, name).not.toContain("ADE_INSTALL_GITHUB_TOKEN");
    }
    // the token it gets can only read: top-level permissions are contents: read alone, and the job adds none
    const block = top.slice(top.search(/^permissions:/m)).split("\n");
    const end = block.findIndex((l, i) => i > 0 && /^\S/.test(l));
    expect(
      block
        .slice(0, end < 0 ? undefined : end)
        .map((l) => l.trimEnd())
        .filter((l) => l !== ""),
    ).toEqual(["permissions:", "  contents: read"]);
    expect(installer).not.toMatch(/^\s+permissions:/m);
  });
});
