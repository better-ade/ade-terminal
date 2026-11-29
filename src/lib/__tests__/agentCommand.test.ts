import { describe, it, expect } from "vitest";
import { buildLaunchCommand } from "../agentCommand";
import type { LaunchRules } from "../launchRules";

/** Orgo's ask rules, as `loadLaunchRules` hands them over, and the flag they become. */
const R: LaunchRules = { ask: ["mcp__*orgo*__*create*", "mcp__*orgo*__*stop*"], continuousDeny: [], guard: null };
const S = ` --settings '{"permissions":{"ask":["mcp__*orgo*__*create*","mcp__*orgo*__*stop*"]}}'`;

/** The arguments a POSIX shell would split a command into: single quotes only, as shellQuote writes. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      word = (word ?? "") + command.slice(i + 1, end);
      i = end;
    } else if (c === "\\") {
      word = (word ?? "") + command[++i];
    } else if (c === " ") {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

describe("Orgo's ask rules on the launch line", () => {
  /** The one `--settings` value of a launch, parsed. */
  function settingsOf(r: ReturnType<typeof buildLaunchCommand>, label: string): Record<string, unknown> {
    if (r.kind !== "command") throw new Error(`expected a command: ${label}`);
    const words = shellWords(r.command);
    const flags = words.flatMap((w, i) => (w === "--settings" ? [words[i + 1]] : []));
    expect(flags, label).toHaveLength(1);
    return JSON.parse(flags[0]);
  }

  const MODES = [{}, { continuous: true }];

  it("a launch with no guard carries only the ask rules", () => {
    const rules: LaunchRules = { ask: ["mcp__*orgo*__*create*", "mcp__*orgo*__*heal_*", "it's"], continuousDeny: [], guard: null };
    for (const provider of ["claude", "deepseek"] as const) {
      for (const opts of MODES) {
        const label = `${provider} ${JSON.stringify(opts)}`;
        const value = settingsOf(buildLaunchCommand(provider, { rules, ...opts }), label);
        // Exactly the ask rules: no disableAllHooks and no hooks without a guard.
        expect(value, label).toEqual({ permissions: { ask: rules.ask } });
        expect(Object.keys(value), label).toEqual(["permissions"]);
      }
    }
    // The exact bytes, so the value is the one the plan and the gating check name.
    const r = buildLaunchCommand("claude", { rules: R });
    expect(r.kind === "command" && r.command).toContain(S);
    // Codex is not Claude Code: it launches plain, with no rules.
    expect(buildLaunchCommand("codex", { rules })).toEqual({ kind: "command", command: "codex" });
    // Ollama is not Claude Code and ignores them.
    const o = buildLaunchCommand("ollama", { rules });
    expect(o.kind === "command" && o.command).not.toContain("--settings");
  });

  it("a launch with a guard carries the rules, the guard and disableAllHooks:false", () => {
    const rules: LaunchRules = { ask: ["mcp__*orgo*__*create*"], continuousDeny: [], guard: { interactive: "X", headless: "Y" } };
    const hooks = (command: string) => ({
      PreToolUse: [{ matcher: "Bash|Monitor", hooks: [{ type: "command", command, timeout: 5, onFailure: "block" }] }],
    });
    for (const provider of ["claude", "deepseek"] as const) {
      for (const opts of MODES) {
        const label = `${provider} ${JSON.stringify(opts)}`;
        const value = settingsOf(buildLaunchCommand(provider, { rules, ...opts }), label);
        expect(Object.keys(value), label).toEqual(["permissions", "disableAllHooks", "hooks"]);
        expect(value, label).toEqual({ permissions: { ask: rules.ask }, disableAllHooks: false, hooks: hooks("X") });
      }
    }
  });

  it("cannot be called without the rules", () => {
    // @ts-expect-error rules are required, so no launch path can leave them out
    expect(() => buildLaunchCommand("claude", {})).toThrow();
    // @ts-expect-error and so are the options that hold them
    expect(() => buildLaunchCommand("claude")).toThrow();
  });
});

describe("buildLaunchCommand", () => {
  it("emits claude's exact command", () => {
    const result = buildLaunchCommand("claude", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toBe(`claude${S}`);
  });

  it("emits claude's exact command in continuous mode", () => {
    const result = buildLaunchCommand("claude", { rules: R, continuous: true });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toBe(`claude --dangerously-skip-permissions${S}`);
  });

  it("adds the skip-permissions flag only in continuous mode", () => {
    const plain = buildLaunchCommand("claude", { rules: R });
    const cont = buildLaunchCommand("claude", { rules: R, continuous: true });
    if (plain.kind !== "command" || cont.kind !== "command") throw new Error("expected commands");
    expect(plain.command.includes("--dangerously-skip-permissions")).toBe(false);
    expect(cont.command.includes("--dangerously-skip-permissions")).toBe(true);
  });

  /**
   * DeepSeek publishes an Anthropic-compatible endpoint, so this is the claude
   * binary with its base URL and model redirected. That is what makes it the
   * one third-party provider with real role delivery: the flag is claude's own,
   * already verified, rather than a convention guessed at from docs.
   *
   * The key is never interpolated. It is read from the environment the vault
   * already populates, so it stays out of the command string, the shell
   * history and the process arguments.
   */
  it("emits deepseek as claude redirected at the compatible endpoint", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toBe(
      "ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic " +
        'ANTHROPIC_AUTH_TOKEN="$DEEPSEEK_API_KEY" ' +
        "ANTHROPIC_MODEL=deepseek-v4-pro " +
        "ANTHROPIC_DEFAULT_OPUS_MODEL=deepseek-v4-pro " +
        "ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-v4-pro " +
        "ANTHROPIC_DEFAULT_HAIKU_MODEL=deepseek-v4-pro " +
        "CLAUDE_CODE_SUBAGENT_MODEL=deepseek-v4-pro " +
        "CLAUDE_CODE_EFFORT_LEVEL=max " +
        `claude${S}`
    );
  });

  /**
   * Every tier is redirected, not just the default. claude asks for an opus,
   * sonnet or haiku model by name depending on the task and on sub-agent
   * config; any tier left unmapped would be served by DeepSeek but recorded in
   * the transcript under its Claude name, and then priced as Anthropic.
   */
  it("redirects every model tier, so no request escapes under a claude name", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    for (const key of [
      "ANTHROPIC_MODEL",
      "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_SONNET_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "CLAUDE_CODE_SUBAGENT_MODEL",
    ]) {
      expect(result.command).toContain(`${key}=deepseek-v4-pro`);
    }
  });

  /**
   * The model identifier carries no context-window suffix. DeepSeek's docs
   * render "deepseek-v4-pro" in bold, and the escape sequence reads as a
   * trailing "[1m]" when the page is scraped; pasting that through would send
   * an identifier the API does not know.
   */
  it("uses the bare model identifier, with no [1m] suffix", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).not.toContain("[1m]");
  });

  it("asks for maximum reasoning effort", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toContain("CLAUDE_CODE_EFFORT_LEVEL=max");
  });

  it("never puts the deepseek key itself in the command", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toContain('"$DEEPSEEK_API_KEY"');
    expect(result.command).not.toMatch(/sk-[a-zA-Z0-9]/);
  });

  /**
   * Pinning the model matters for more than routing. ADE prices Claude Code
   * transcripts by model name, and deepseek-* matches no price pattern, so the
   * spend is correctly left out rather than charged at Anthropic's rates.
   * Without this, claude would request claude-sonnet-*, DeepSeek would serve it,
   * and the transcript would be priced as if Anthropic had.
   */
  it("pins the model so deepseek usage is not priced as anthropic", () => {
    const result = buildLaunchCommand("deepseek", { rules: R });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toContain("ANTHROPIC_MODEL=deepseek-v4-pro");
  });

  it("honours continuous mode for deepseek too", () => {
    const result = buildLaunchCommand("deepseek", { rules: R, continuous: true });
    if (result.kind !== "command") throw new Error("expected a command");
    expect(result.command).toContain(`claude --dangerously-skip-permissions${S}`);
  });

  it("runs the ollama model from settings, with no role file", () => {
    const result = buildLaunchCommand("ollama", { rules: R, ollamaModel: "llama3" });
    expect(result).toEqual({ kind: "command", command: "ollama run 'llama3'" });
    expect(result.command).not.toMatch(/--system|ollama create|\.ade\/roles/);
  });

  it("quotes the ollama model, so shell metacharacters stay one argument", () => {
    const result = buildLaunchCommand("ollama", { rules: R, ollamaModel: "llama3; echo O'Brien" });
    expect(shellWords(result.command)).toEqual(["ollama", "run", "llama3; echo O'Brien"]);
  });

  it("defaults the ollama model", () => {
    expect(buildLaunchCommand("ollama", { rules: R }).command).toBe("ollama run 'deepseek-r1'");
  });

  it("launches codex as the plain CLI", () => {
    expect(buildLaunchCommand("codex", { rules: R })).toEqual({ kind: "command", command: "codex" });
  });

  it("never emits a raw newline, which would submit a partial command", () => {
    for (const provider of ["claude", "deepseek", "ollama", "codex"] as const) {
      const result = buildLaunchCommand(provider, { rules: R, ollamaModel: "llama3" });
      expect(result.command, provider).not.toMatch(/[\r\n]/);
    }
  });

  it("carries no role or system-prompt file for any provider", () => {
    for (const provider of ["claude", "deepseek", "ollama", "codex"] as const) {
      expect(buildLaunchCommand(provider, { rules: R }).command, provider).not.toMatch(/append-system-prompt|\.ade\/roles/);
    }
  });
});
