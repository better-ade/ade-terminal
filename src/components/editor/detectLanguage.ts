/*
 * Story DH1: the file-language table, moved here from MonacoWrapper as it was,
 * so a component outside Monaco's chunk (the review pop-ups) can name a file's
 * language without loading Monaco. It imports nothing; MonacoWrapper re-exports it.
 */

const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript", tsx: "typescript",
  js: "javascript", jsx: "javascript",
  rs: "rust", py: "python", go: "go",
  java: "java", c: "c", cpp: "cpp", h: "c",
  rb: "ruby", swift: "swift", kt: "kotlin",
  json: "json", yaml: "yaml", yml: "yaml",
  // Story CT16: Monaco has no TOML; ini colours its sections, keys and comments.
  toml: "ini", ini: "ini",
  css: "css", scss: "scss", less: "less",
  html: "html", htm: "html",
  md: "markdown", markdown: "markdown",
  sh: "shell", bash: "shell", zsh: "shell",
  sql: "sql", graphql: "graphql",
  xml: "xml", svg: "xml",
  dockerfile: "dockerfile",
  mmd: "markdown", mermaid: "markdown",
  txt: "plaintext", log: "plaintext", csv: "plaintext",
  env: "plaintext", lock: "json", conf: "plaintext", cfg: "plaintext",
  proto: "protobuf",
  sol: "sol", vy: "python", move: "rust", cairo: "rust",
  // Story CT16: more of Monaco's languages.
  mjs: "javascript", cjs: "javascript", mts: "typescript", cts: "typescript",
  php: "php", cs: "csharp", scala: "scala", lua: "lua", dart: "dart", r: "r",
  pl: "perl", pm: "perl", ps1: "powershell", bat: "bat", cmd: "bat",
  ex: "elixir", exs: "elixir", clj: "clojure", fs: "fsharp", jl: "julia",
  tf: "hcl", hcl: "hcl", gql: "graphql", vue: "html", svelte: "html", mdx: "mdx",
  hpp: "cpp", cc: "cpp", cxx: "cpp", hh: "cpp", kts: "kotlin",
  jsonc: "json", json5: "json",
};

/** Story CT16: files known by name (lower case). Monaco has no Makefile language; its recipes are shell. */
const NAME_TO_LANGUAGE: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "shell", gnumakefile: "shell",
  ".bashrc": "shell", ".zshrc": "shell", ".profile": "shell", ".bash_profile": "shell",
  gemfile: "ruby", rakefile: "ruby",
};

/** Story CT16: a `#!` line's interpreter (lower case); `python*` is matched apart. */
const INTERPRETER_TO_LANGUAGE: Record<string, string> = {
  bash: "shell", sh: "shell", zsh: "shell", dash: "shell", ksh: "shell",
  node: "javascript", deno: "typescript", bun: "typescript",
  ruby: "ruby", perl: "perl", php: "php", pwsh: "powershell", lua: "lua", rscript: "r",
};

/** The language a `#!` first line names, through `/usr/bin/env [-S] X` too; null when none. */
function shebangLanguage(text: string): string | null {
  if (!text.startsWith("#!")) return null;
  const end = text.indexOf("\n");
  const words = text.slice(2, end === -1 ? undefined : end).trim().split(/\s+/);
  let program = words[0]?.split("/").pop() ?? "";
  if (program === "env") {
    // Past env's flags (-S, -i) and its VAR=value settings.
    program = words.slice(1).find((w) => !w.startsWith("-") && !w.includes("=")) ?? "";
  }
  program = program.toLowerCase();
  if (/^python[\d.]*$/.test(program)) return "python";
  return INTERPRETER_TO_LANGUAGE[program] ?? null;
}

/**
 * The Monaco language for a file (story CT16): its extension, else its name
 * (`Makefile`, `Dockerfile.dev`, `.zshrc`), else `text`'s `#!` line, else
 * plain text. A known extension wins over a `#!`.
 */
export function detectLanguage(filePath: string, text?: string): string {
  const basename = filePath.split("/").pop()?.toLowerCase() ?? "";
  // A name with no dot has no extension (`bin/doctor`); `.env`'s is `env`.
  const ext = basename.includes(".") ? basename.split(".").pop() ?? "" : "";
  const byExt = EXT_TO_LANGUAGE[ext];
  if (byExt) return byExt;
  const byName = NAME_TO_LANGUAGE[basename] ?? (basename.startsWith("dockerfile.") ? "dockerfile" : undefined);
  if (byName) return byName;
  return (text !== undefined && shebangLanguage(text)) || "plaintext";
}
