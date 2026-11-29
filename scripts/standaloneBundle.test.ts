import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story ST1, slice 1: the app bundles no BMAD (st_no_bmad_bundle). ade brings
 * the method; the installer carries a terminal.
 */
const ROOT = resolve(__dirname, "..");
const conf = JSON.parse(readFileSync(resolve(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
const resources: Record<string, string> | string[] = conf.bundle?.resources ?? {};
const entries = Array.isArray(resources) ? resources : [...Object.keys(resources), ...Object.values(resources)];

describe("st_no_bmad_bundle: the installer carries no BMAD", () => {
  it("tauri.conf.json bundles no bmad, bmad-v6, ade-runtime.mjs or personas resource", () => {
    for (const entry of entries) {
      expect(entry, entry).not.toMatch(/bmad|ade-runtime\.mjs|personas/i);
    }
  });

  it("the resource folders and the runtime are gone", () => {
    for (const gone of ["bmad", "bmad-v6", "ade-runtime.mjs", "personas"]) {
      expect(existsSync(resolve(ROOT, "src-tauri/resources", gone)), gone).toBe(false);
    }
    expect(existsSync(resolve(ROOT, "vite.runtime.config.ts"))).toBe(false);
  });

  it("the build makes no BMAD runtime", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
    expect(JSON.stringify(pkg.scripts)).not.toMatch(/runtime|bmad/i);
  });
});

describe("st_no_bmad_bundle (slice 2): the installer carries no method layer", () => {
  const plugin = resolve(ROOT, "claude-plugin/plugins/ade");

  it("tauri.conf.json bundles no personas or roles resource", () => {
    for (const entry of entries) {
      expect(entry, entry).not.toMatch(/personas|roles|ade-setup/i);
    }
  });

  it("the bundled plugin carries anti-slop and no profile agents or architect skills", () => {
    expect(existsSync(resolve(plugin, "hooks/hooks.json"))).toBe(true);
    expect(existsSync(resolve(plugin, "skills/anti-slop"))).toBe(true);
    expect(existsSync(resolve(plugin, "agents"))).toBe(false);
    const skills = readdirSync(resolve(plugin, "skills"));
    expect(skills.filter((s) => s.startsWith("arch-"))).toEqual([]);
  });

  it("the vendored roles and their sync script are gone", () => {
    expect(existsSync(resolve(ROOT, "vendor/ade-setup"))).toBe(false);
    expect(existsSync(resolve(ROOT, "scripts/syncAgents.mjs"))).toBe(false);
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
    expect(JSON.stringify(pkg.scripts)).not.toMatch(/sync:agents|gen:plugin|syncAgents|pluginContent/);
  });
});
