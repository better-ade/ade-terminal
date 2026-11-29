import type { LaunchRules } from "./launchRules";

export type Provider = "claude" | "codex" | "deepseek" | "ollama";

export interface LaunchOptions {
  /**
   * Permission rules every claude and deepseek launch carries, from
   * `loadLaunchRules()`. Required, so no launch path can leave them out.
   */
  rules: LaunchRules;
  continuous?: boolean;
  ollamaModel?: string;
}

export type LaunchResult = { kind: "command"; command: string };

/** Single-quote for POSIX shells, escaping any embedded single quote. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export const DEEPSEEK_BASE_URL = "https://api.deepseek.com/anthropic";
/**
 * The model every tier is mapped to.
 *
 * Bare, with no context-window suffix: DeepSeek's docs render the identifier
 * in bold, and the escape sequence scrapes as a trailing "[1m]". Pasted
 * through, that is an identifier the API does not know.
 */
export const DEEPSEEK_MODEL = "deepseek-v4-pro";

/**
 * The one `--settings` value of a launch. `permissions` always. Only with a
 * guard, `disableAllHooks: false` and the guard's hook together: a settings
 * file's `disableAllHooks: true` would otherwise turn the guard off, and
 * without a guard the user's hook settings stand untouched.
 */
function launchSettings(opts: LaunchOptions): Record<string, unknown> {
  const { ask, guard } = opts.rules;
  if (!guard) return { permissions: { ask } };
  const command = guard.interactive;
  return {
    permissions: { ask },
    disableAllHooks: false,
    hooks: { PreToolUse: [{ matcher: "Bash|Monitor", hooks: [{ type: "command", command, timeout: 5, onFailure: "block" }] }] },
  };
}

/**
 * The claude invocation both the claude and deepseek providers launch.
 *
 * `--settings` adds the ask rules to the session's own permission lists, on
 * top of the user's and the project's files, in any folder and any mode:
 * Claude Code asks for a tool an ask rule matches even when permissions are
 * skipped, and the session cannot edit its own command line.
 */
function claudeCommand(opts: LaunchOptions): string {
  const flags = opts.continuous ? " --dangerously-skip-permissions" : "";
  return `claude${flags} --settings ${shellQuote(JSON.stringify(launchSettings(opts)))}`;
}

/** Build the shell command that launches a provider's CLI in a terminal. */
export function buildLaunchCommand(provider: Provider, opts: LaunchOptions): LaunchResult {
  switch (provider) {
    case "claude": {
      return { kind: "command", command: claudeCommand(opts) };
    }

    /**
     * DeepSeek publishes an Anthropic-compatible endpoint, so this is the
     * claude binary with its base URL and model redirected rather than a
     * different CLI.
     *
     * The key is referenced, never interpolated. $DEEPSEEK_API_KEY is read
     * from the environment the secrets vault already populates, so the value
     * stays out of this string, the shell history and the process arguments.
     *
     * ANTHROPIC_MODEL is pinned for a second reason beyond routing: ADE prices
     * Claude Code transcripts by model name, and `deepseek-*` matches none of
     * the price patterns, so the spend is correctly excluded and named rather
     * than charged at Anthropic's rates. Left unset, claude would ask for
     * claude-sonnet-*, DeepSeek would serve it, and the transcript would be
     * priced as though Anthropic had.
     */
    case "deepseek": {
      // Every tier, not just the default. claude picks an opus, sonnet or
      // haiku model by name depending on the task and on sub-agent config, and
      // any tier left unmapped would still be served by DeepSeek but recorded
      // in the transcript under its Claude name, and then priced as Anthropic.
      const env = [
        `ANTHROPIC_BASE_URL=${DEEPSEEK_BASE_URL}`,
        `ANTHROPIC_AUTH_TOKEN="$DEEPSEEK_API_KEY"`,
        `ANTHROPIC_MODEL=${DEEPSEEK_MODEL}`,
        `ANTHROPIC_DEFAULT_OPUS_MODEL=${DEEPSEEK_MODEL}`,
        `ANTHROPIC_DEFAULT_SONNET_MODEL=${DEEPSEEK_MODEL}`,
        `ANTHROPIC_DEFAULT_HAIKU_MODEL=${DEEPSEEK_MODEL}`,
        `CLAUDE_CODE_SUBAGENT_MODEL=${DEEPSEEK_MODEL}`,
        `CLAUDE_CODE_EFFORT_LEVEL=max`,
      ].join(" ");
      return { kind: "command", command: `${env} ${claudeCommand(opts)}` };
    }

    case "ollama":
      // ollamaModel is free text from Settings, so it is quoted.
      return { kind: "command", command: `ollama run ${shellQuote(opts.ollamaModel || "deepseek-r1")}` };

    case "codex":
      return { kind: "command", command: "codex" };
  }
}
