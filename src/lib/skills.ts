/**
 * The person's and the project's Claude Code skills, for the command palette.
 * A skill is a folder under `.claude/skills` with a `SKILL.md`; the folder's
 * name is what `/` invokes. https://code.claude.com/docs/en/skills
 */
import { invoke } from "@tauri-apps/api/core";

export interface Skill {
  name: string;
  description?: string;
}

/** Only such a name ever reaches the scratchpad (hidden folders fail it too). */
const NAME = /^[A-Za-z0-9_:-]+$/;
/** The frontmatter is at the top; the rest of the file isn't read. */
const HEAD_BYTES = 16 * 1024;

/** One frontmatter value: plain, quoted, or a `>` / `|` block, as one line. */
function value(lines: string[], key: string): string {
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at < 0) return "";
  const parts = [lines[at].slice(key.length + 1).trim()];
  if (/^[>|][-+0-9]*$/.test(parts[0])) parts.shift();
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    parts.push(line.trim());
  }
  const text = parts.filter(Boolean).join(" ");
  const quoted = /^(["'])(.*)\1$/.exec(text);
  if (!quoted) return text;
  return quoted[1] === '"' ? quoted[2].replace(/\\(["\\])/g, "$1") : quoted[2].replace(/''/g, "'");
}

export function parseSkill(text: string): { description?: string; userInvocable: boolean } {
  const block = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  const lines = block ? block[1].split(/\r?\n/) : [];
  return {
    description: value(lines, "description") || undefined,
    userInvocable: value(lines, "user-invocable").toLowerCase() !== "false",
  };
}

async function readFolder(dir: string) {
  // A missing folder is a person with no skills.
  const entries = (await invoke<{ name: string }[] | null>("list_directory", { path: dir }).catch(() => [])) ?? [];
  // `is_dir` is false for a symlinked skill folder, so every entry is tried:
  // one with no readable SKILL.md is not a skill.
  const found = await Promise.all(
    entries.filter(({ name }) => NAME.test(name)).map(async ({ name }) => {
      try {
        const head = await invoke<{ text: string }>("read_text_head", { path: `${dir}/${name}/SKILL.md`, maxBytes: HEAD_BYTES });
        return { name, ...parseSkill(head.text) };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((s) => s !== null);
}

/** Personal skills, then those of the project around `cwd`. A personal skill
 *  wins over the project's of the same name, hidden from `/` or not. */
export async function listSkills(cwd: string | null): Promise<Skill[]> {
  const root = cwd ? await invoke<string>("project_root", { path: cwd }).catch(() => cwd) : null;
  const folders = await Promise.all(["~", ...(root ? [root] : [])].map((base) => readFolder(`${base}/.claude/skills`)));
  const byName = new Map<string, (typeof folders)[number][number]>();
  for (const folder of folders) {
    for (const skill of [...folder].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
  }
  return [...byName.values()].filter((s) => s.userInvocable).map(({ name, description }) => ({ name, description }));
}
