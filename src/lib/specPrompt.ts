import { invoke } from "@tauri-apps/api/core";

const MAX_NAMES = 100;

/** Whether a file is named like a prompt `writeSpecPrompt` writes. */
export const isSpecPrompt = (path: string): boolean => /\.spec-prompt(-\d+)?\.md$/i.test(path);

/**
 * Write a draft spec prompt beside its diagram as `<name>.spec-prompt.md`, or `-2`, `-3`, … when the name is
 * taken: an earlier prompt may hold the user's edits, so it is never replaced. Returns the path written.
 */
export async function writeSpecPrompt(diagramPath: string, prompt: string): Promise<string> {
  const base = `${diagramPath.replace(/\.(mmd|mermaid)$/i, "")}.spec-prompt`;
  for (let n = 1; n <= MAX_NAMES; n++) {
    const path = `${base}${n === 1 ? "" : `-${n}`}.md`;
    if (await invoke<boolean>("write_new_text_file", { path, content: prompt })) return path;
  }
  throw new Error(`${MAX_NAMES} spec prompts for this diagram already exist`);
}
