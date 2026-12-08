import { describe, it, expect, vi } from "vitest";

vi.mock("@monaco-editor/react", () => import("./monacoStub"));
vi.mock("../monacoSetup", () => ({}));

import { detectLanguage } from "../MonacoWrapper";

/**
 * Story CT16: the language from the file, not only its extension. Each
 * describe is one acceptance criterion, named as the story names it.
 */

const map = (paths: string[]) => Object.fromEntries(paths.map((p) => [p, detectLanguage(p)]));
const all = (exts: string[]) => exts.map((e) => `x.${e}`);

describe("ct16_lang_ext", () => {
  it("ct16_lang_ext: the new extensions map as listed", () => {
    const expected: Record<string, string> = {
      mjs: "javascript", cjs: "javascript",
      mts: "typescript", cts: "typescript",
      php: "php", cs: "csharp", scala: "scala", lua: "lua", dart: "dart", r: "r",
      pl: "perl", pm: "perl", ps1: "powershell", bat: "bat", cmd: "bat",
      ex: "elixir", exs: "elixir", clj: "clojure", fs: "fsharp", jl: "julia",
      tf: "hcl", hcl: "hcl", gql: "graphql", vue: "html", svelte: "html", mdx: "mdx",
      hpp: "cpp", cc: "cpp", cxx: "cpp", hh: "cpp", kts: "kotlin",
      jsonc: "json", json5: "json",
    };
    const got = Object.fromEntries(Object.keys(expected).map((e) => [e, detectLanguage(`src/x.${e}`)]));
    expect(got).toEqual(expected);
    // Case does not matter, as before.
    expect(detectLanguage("Build.PS1")).toBe("powershell");
  });

  it("ct16_lang_ext: x.toml is ini", () => {
    expect(detectLanguage("x.toml")).toBe("ini");
    expect(detectLanguage("src-tauri/Cargo.toml")).toBe("ini");
  });

  it("ct16_lang_ext: the existing ones are unchanged", () => {
    const existing: Record<string, string> = {
      ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
      rs: "rust", py: "python", go: "go", java: "java", c: "c", cpp: "cpp", h: "c",
      rb: "ruby", swift: "swift", kt: "kotlin", json: "json", yaml: "yaml", yml: "yaml", ini: "ini",
      css: "css", scss: "scss", less: "less", html: "html", htm: "html",
      md: "markdown", markdown: "markdown", sh: "shell", bash: "shell", zsh: "shell",
      sql: "sql", graphql: "graphql", xml: "xml", svg: "xml", dockerfile: "dockerfile",
      mmd: "markdown", mermaid: "markdown", txt: "plaintext", log: "plaintext", csv: "plaintext",
      env: "plaintext", lock: "json", conf: "plaintext", cfg: "plaintext", proto: "protobuf",
      sol: "sol", vy: "python", move: "rust", cairo: "rust",
    };
    const got = map(all(Object.keys(existing)));
    expect(got).toEqual(Object.fromEntries(Object.entries(existing).map(([e, l]) => [`x.${e}`, l])));
    expect(detectLanguage("Dockerfile")).toBe("dockerfile");
    expect(detectLanguage(".env")).toBe("plaintext");
  });
});

describe("ct16_lang_names", () => {
  it("ct16_lang_names: Dockerfile.dev, Makefile, .zshrc and Gemfile map as listed", () => {
    expect(map(["Dockerfile.dev", "Makefile", ".zshrc", "Gemfile"])).toEqual({
      "Dockerfile.dev": "dockerfile",
      Makefile: "shell",
      ".zshrc": "shell",
      Gemfile: "ruby",
    });
  });

  it("ct16_lang_names: the rest of the names, under a folder too", () => {
    expect(map([
      "docker/Dockerfile.prod", "GNUmakefile", "/home/me/.bashrc", "/home/me/.profile", "/home/me/.bash_profile",
      "Rakefile", "app/Gemfile",
    ])).toEqual({
      "docker/Dockerfile.prod": "dockerfile",
      GNUmakefile: "shell",
      "/home/me/.bashrc": "shell",
      "/home/me/.profile": "shell",
      "/home/me/.bash_profile": "shell",
      Rakefile: "ruby",
      "app/Gemfile": "ruby",
    });
  });
});

describe("ct16_lang_shebang", () => {
  it("ct16_lang_shebang: with no known extension, the first line's #! names the language", () => {
    expect(detectLanguage("bin/doctor", "#!/bin/bash\necho hi\n")).toBe("shell");
    expect(detectLanguage("scripts/run", "#!/usr/bin/env python3\nprint(1)\n")).toBe("python");
    expect(detectLanguage("ade", "#!/usr/bin/env -S deno run --allow-read\nconsole.log(1)\n")).toBe("typescript");
    expect(detectLanguage("tool", "#!/usr/bin/env node\nconsole.log(1)\n")).toBe("javascript");
  });

  it("ct16_lang_shebang: the rest of the interpreters, and CRLF", () => {
    const cases: [string, string][] = [
      ["#!/bin/sh", "shell"], ["#!/bin/zsh", "shell"], ["#!/bin/dash", "shell"], ["#!/bin/ksh", "shell"],
      ["#!/usr/bin/python", "python"], ["#!/usr/local/bin/python3.12", "python"],
      ["#!/usr/bin/env bun", "typescript"], ["#!/usr/bin/env ruby", "ruby"], ["#!/usr/bin/perl -w", "perl"],
      ["#!/usr/bin/env php", "php"], ["#!/usr/bin/env pwsh", "powershell"], ["#!/usr/bin/env lua", "lua"],
      ["#!/usr/bin/env Rscript", "r"], ["#! /bin/bash", "shell"], ["#!/bin/bash\r", "shell"],
    ];
    const got = cases.map(([line]) => detectLanguage("bin/x", `${line}\nrest\n`));
    expect(got).toEqual(cases.map(([, lang]) => lang));
  });

  it("ct16_lang_shebang: x.ts starting #!/usr/bin/env node stays typescript", () => {
    expect(detectLanguage("x.ts", "#!/usr/bin/env node\nconst a = 1;\n")).toBe("typescript");
  });

  it("ct16_lang_shebang: no extension and no #! is plaintext", () => {
    expect(detectLanguage("bin/doctor", "echo hi\n")).toBe("plaintext");
    expect(detectLanguage("bin/doctor")).toBe("plaintext");
    expect(detectLanguage("bin/doctor", "#!/usr/bin/env unknown-thing\n")).toBe("plaintext");
  });
});
