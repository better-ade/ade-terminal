import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * CT15: the ADE Computer on an Apple Silicon Mac is linux/arm64, so the release builds Linux arm64 and
 * docs/install.sh installs it.
 */
const root = resolve(__dirname, "..");
const release = readFileSync(resolve(root, ".github/workflows/release.yml"), "utf8");

/** The matrix row that names this target, as text up to the next row. */
function row(target: string): string {
  const rows = release.split(/\n\s*- platform: /);
  return rows.find((r) => r.includes(`target: ${target}`)) ?? "";
}

describe("the release builds Linux arm64", () => {
  it("the matrix has a Linux arm64 row that may fail without failing the release", () => {
    const arm = row("aarch64-unknown-linux-gnu");
    expect(arm.startsWith("ubuntu-22.04-arm")).toBe(true);
    expect(arm).toMatch(/optional: true/);
    expect(release).toMatch(/continue-on-error: \$\{\{ matrix\.optional == true \}\}/);
    // the rows that ship today stay required
    expect(row("x86_64-unknown-linux-gnu")).not.toMatch(/optional/);
  });

  it("every Linux step runs on both Linux rows", () => {
    expect(release).not.toMatch(/matrix\.platform == 'ubuntu-22\.04'/);
    const gated = (name: string) => {
      const at = release.indexOf(`- name: ${name}`);
      return release.slice(at, at + 200).match(/if: (.*)/)?.[1] ?? "";
    };
    expect(gated("Install Linux dependencies")).toBe("startsWith(matrix.platform, 'ubuntu')");
    expect(gated("AppImage must carry a .DirIcon")).toBe("startsWith(matrix.platform, 'ubuntu')");
  });

  it("ct15b_xdg_utils: the Linux dependencies include xdg-utils (Tauri's AppImage bundles /usr/bin/xdg-open)", () => {
    const at = release.indexOf("- name: Install Linux dependencies");
    const step = release.slice(at, release.indexOf("\n      - name:", at + 1));
    expect(step).toMatch(/apt-get install -y[^\n]*\\\n(?:\s+[\w.-]+ \\\n)*\s+xdg-utils\n/);
  });

  it("the release notes list Linux arm64", () => {
    expect(release).toMatch(/\| \*\*Linux\*\* \| `\.deb` \/ `\.AppImage` \| x64, arm64 \|/);
  });
});

describe("install.sh installs the Linux arm64 build", () => {
  const assets = [
    "Better.Terminal_9.9.9_aarch64.dmg",
    "Better.Terminal_9.9.9_amd64.AppImage",
    "Better.Terminal_9.9.9_amd64.deb",
    "Better.Terminal_9.9.9_aarch64.AppImage",
    "Better.Terminal_9.9.9_arm64.deb",
  ];

  /** Runs install.sh --dry-run with a faked uname and curl; the release has every asset above. */
  function dryRun(machine: string, ...args: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "ct15-"));
    try {
      const bin = join(dir, "bin");
      const files = join(dir, "files");
      mkdirSync(bin);
      mkdirSync(files);
      const base = "https://example.test/download/v9.9.9/";
      const sums = assets.map((a) => {
        writeFileSync(join(files, a), `bytes of ${a}`);
        return `${createHash("sha256").update(`bytes of ${a}`).digest("hex")}  ${a}`;
      });
      writeFileSync(join(files, "SHA256SUMS"), sums.join("\n") + "\n");
      const meta = JSON.stringify({
        tag_name: "v9.9.9",
        assets: [...assets, "SHA256SUMS"].map((a) => ({ browser_download_url: base + a })),
      });
      writeFileSync(join(files, "meta.json"), meta);
      const write = (name: string, body: string) => {
        writeFileSync(join(bin, name), body);
        chmodSync(join(bin, name), 0o755);
      };
      write("uname", `#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo ${machine} ;; esac\n`);
      // curl: the API answers with meta.json; a download with -o copies the named file.
      write(
        "curl",
        `#!/bin/sh\nout=""; url=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done\n` +
          `case "$url" in *api.github.com*) cat "${files}/meta.json" ;; *) cp "${files}/$(basename "$url")" "$out" ;; esac\n`,
      );
      return execFileSync("bash", [resolve(root, "docs/install.sh"), "--dry-run", ...args], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: dir },
        encoding: "utf8",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("picks the arm64 AppImage on Linux aarch64, verified", () => {
    const out = dryRun("aarch64");
    expect(out).toContain("platform: Linux arm64 (AppImage)");
    expect(out).toContain("sha256 matches");
    expect(out).toContain("would install Better.Terminal_9.9.9_aarch64.AppImage");
  });

  it("picks the arm64 .deb with --deb, and x86_64 keeps the amd64 AppImage", () => {
    expect(dryRun("arm64", "--deb")).toContain("would install Better.Terminal_9.9.9_arm64.deb");
    expect(dryRun("x86_64")).toContain("would install Better.Terminal_9.9.9_amd64.AppImage");
  });
});
