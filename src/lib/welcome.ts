/**
 * The first-run Welcome card (story D1). Its done key is the Tour's old one,
 * so a user who has seen the Tour does not see the card either.
 */
export const WELCOME_DONE_KEY = "better-terminal-tour-done";

/** Asked for by the palette's "Show welcome and tour"; Welcome listens. */
export const SHOW_WELCOME_EVENT = "show-welcome";

export const requestWelcome = () => window.dispatchEvent(new CustomEvent(SHOW_WELCOME_EVENT));

export const welcomeDone = (): boolean => {
  try {
    return !!localStorage.getItem(WELCOME_DONE_KEY);
  } catch {
    return true; // localStorage unavailable: don't show it
  }
};

export const markWelcomeDone = () => {
  try {
    localStorage.setItem(WELCOME_DONE_KEY, "true");
  } catch {
    // localStorage may be unavailable
  }
};

/** The tools the card checks, and how to install each one (coordinator's defaults). */
export const WELCOME_TOOLS = [
  { name: "git", install: "xcode-select --install", note: null },
  { name: "claude", install: "npm install -g @anthropic-ai/claude-code", note: "needed for agents" },
  { name: "gh", install: "brew install gh", note: "optional" },
] as const;
