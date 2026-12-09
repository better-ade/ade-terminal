import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";

/**
 * Story DT1b: a tab that runs a saved connection takes only what the user
 * types or sends. `writePty` refuses every other write to it, so every write
 * must say which it is. `ptyWriters.sites.json` lists each place in src/
 * (outside tests) that writes to a PTY: a call of `writePty` or
 * `writePtyInput`, or `invoke("write_pty")`, by file, enclosing function and
 * class. This test reads the code and the list, and fails when they differ:
 * a site not listed, a listed site that is gone, a `user send` that lacks
 * `{ userSend: true }`, or any other site that passes one. A writer reached
 * any other way (an alias, a function passed around, the command name in a
 * variable) fails too, as one the list can't vouch for.
 */

const REPO = resolve(__dirname, "../../..");
const SRC = resolve(REPO, "src");
const LIST = resolve(SRC, "lib/ptyWriters.sites.json");

const CLASSES = ["terminal input", "user send", "refused in a connection"] as const;
type Site = { file: string; function: string; class: string };
type Found = { file: string; function: string; line: number; userSend: boolean; mentionsUserSend: boolean };
type Scan = { sites: Found[]; strays: string[] };

const WRITERS = new Set(["writePty", "writePtyInput"]);

/** Every .ts and .tsx file under src/, tests left out, keyed by its path from the repository root. */
function sourceTree(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "__tests__") walk(path);
      } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
        files[relative(REPO, path).split(sep).join("/")] = readFileSync(path, "utf8");
      }
    }
  };
  walk(SRC);
  return files;
}

const isWritePtyName = (node: ts.Node | undefined) =>
  !!node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === "write_pty";

/** The name a function is known by: its own, or the variable or property it is assigned to (`useCallback` included). */
function nameOf(node: ts.Node): string | undefined {
  if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && ts.isIdentifier(node.name)) return node.name.text;
  return undefined;
}

/** The function a call sits in, by the nearest name it has; an anonymous callback is part of the function around it. */
function enclosingFunction(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isFunctionExpression(n)) && n.name) return n.name.getText();
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const named = nameOf(n.parent) ?? (ts.isCallExpression(n.parent) ? nameOf(n.parent.parent) : undefined);
      if (named) return named;
    }
  }
  return "(top level)";
}

/** Whether `call` is a PTY write, by its callee. */
function isWriterCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
  if (name !== undefined && WRITERS.has(name)) return true;
  return name === "invoke" && isWritePtyName(call.arguments[0]);
}

/** Whether `call` passes `{ userSend: true }` as writePty's options, written out. */
function passesUserSend(call: ts.CallExpression): boolean {
  const opts = call.arguments[2];
  return (
    call.arguments.length === 3 &&
    !!opts &&
    ts.isObjectLiteralExpression(opts) &&
    opts.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "userSend" && p.initializer.kind === ts.SyntaxKind.TrueKeyword)
  );
}

/** The PTY writes in `files`, and every other way a writer is reached (`strays`). */
function scan(files: Record<string, string>): Scan {
  const all = Object.entries(files).map(([file, text]) => scanFile(file, text));
  return { sites: all.flatMap((s) => s.sites), strays: all.flatMap((s) => s.strays) };
}

/** Each file read once: a mutation parses only the file it changed. */
const scanned = new Map<string, Scan>();

function scanFile(file: string, text: string): Scan {
  const cached = scanned.get(`${file}\0${text}`);
  if (cached) return cached;
  const sites: Found[] = [];
  const strays: string[] = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const where = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isWriterCall(node)) {
      sites.push({
        file,
        function: enclosingFunction(node),
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        userSend: passesUserSend(node),
        mentionsUserSend: node.arguments.length > 2 || node.arguments.some((a) => a.getText().includes("userSend")),
      });
    } else if (ts.isIdentifier(node) && WRITERS.has(node.text) && !plainUse(node)) {
      strays.push(`${where(node)}: ${node.text} is used other than by a call`);
    } else if (isWritePtyName(node) && !(ts.isCallExpression(node.parent) && isWriterCall(node.parent) && node.parent.arguments[0] === node)) {
      strays.push(`${where(node)}: "write_pty" is named other than as invoke's command`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const result = { sites, strays };
  scanned.set(`${file}\0${text}`, result);
  return result;
}

/** A writer's name where it is called, declared, or imported under its own name. */
function plainUse(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isCallExpression(p) && p.expression === id) return true;
  if (ts.isPropertyAccessExpression(p) && p.name === id && ts.isCallExpression(p.parent) && p.parent.expression === p) return true;
  if (ts.isFunctionDeclaration(p) && p.name === id) return true;
  if (ts.isImportSpecifier(p) && !p.propertyName) return true;
  if (ts.isBindingElement(p) && p.name === id && !p.propertyName) return true;
  return false;
}

/** What is wrong between the code and the list; nothing when they agree. */
function problems(scan: Scan, listed: Site[]): string[] {
  const out = [...scan.strays];
  const key = (s: { file: string; function: string }) => `${s.file} ${s.function}`;
  for (const site of listed) {
    if (!(CLASSES as readonly string[]).includes(site.class)) out.push(`${key(site)}: unknown class "${site.class}"`);
  }
  const counts = new Map<string, number>();
  for (const site of listed) counts.set(key(site), (counts.get(key(site)) ?? 0) + 1);
  for (const found of scan.sites) {
    const left = counts.get(key(found)) ?? 0;
    if (left === 0) out.push(`${found.file}:${found.line}: a PTY write in ${found.function} is not listed`);
    else counts.set(key(found), left - 1);
  }
  for (const [site, left] of counts) if (left > 0) out.push(`${site}: listed, but no PTY write is there`);
  for (const found of scan.sites) {
    const cls = listed.find((s) => key(s) === key(found))?.class;
    if (cls === undefined) continue;
    if (cls === "user send" && !found.userSend) out.push(`${found.file}:${found.line}: a user send in ${found.function} lacks { userSend: true }`);
    if (cls !== "user send" && found.mentionsUserSend) out.push(`${found.file}:${found.line}: ${found.function} is "${cls}" but passes userSend`);
  }
  return out;
}

const listed = (): Site[] => JSON.parse(readFileSync(LIST, "utf8")).sites;

/** `files` with `from` replaced by `to` in `file`; the replaced text must be there exactly once. */
function mutate(files: Record<string, string>, file: string, from: string, to: string): Record<string, string> {
  const text = files[file];
  expect(text.split(from).length - 1, `${file} holds ${JSON.stringify(from)} once`).toBe(1);
  return { ...files, [file]: text.replace(from, to) };
}

describe("story DT1b: the list of PTY writers", () => {
  it("dt1b_every_writer_is_listed", () => {
    const tree = sourceTree();
    const list = listed();

    // The tree as it is agrees with the list, and every class is there.
    expect(problems(scan(tree), list)).toEqual([]);
    expect(new Set(list.map((s) => s.class))).toEqual(new Set(CLASSES));
    expect(scan(tree).sites.length).toBe(list.length);

    // A writer added and not listed.
    const added = mutate(tree, "src/components/SubTerminalNotice.tsx",
      "  const insert = async () => {",
      "  const nudge = () => writePty(1, \"y\\r\");\n  const insert = async () => {");
    expect(problems(scan(added), list)).toEqual([expect.stringMatching(/^src\/components\/SubTerminalNotice\.tsx:\d+: a PTY write in nudge is not listed$/)]);

    // A listed site removed.
    const removed = mutate(tree, "src/App.tsx", "writePty(ptyId, \"\\r\", { userSend: true }).catch(() => {});", "void ptyId;");
    expect(problems(scan(removed), list)).toEqual(["src/App.tsx sendEnterToTerminal: listed, but no PTY write is there"]);

    // userSend: true dropped from a user send.
    const dropped = mutate(tree, "src/components/Scratchpad.tsx",
      "await writePty(ptyId, fullText + \"\\r\", { userSend: true });",
      "await writePty(ptyId, fullText + \"\\r\");");
    expect(problems(scan(dropped), list)).toEqual([expect.stringMatching(/^src\/components\/Scratchpad\.tsx:\d+: a user send in send lacks \{ userSend: true \}$/)]);

    // userSend: true added to a refused site.
    const smuggled = mutate(tree, "src/components/SubTerminalNotice.tsx",
      "await writePty(ptyId, line).catch(() => {});",
      "await writePty(ptyId, line, { userSend: true }).catch(() => {});");
    expect(problems(scan(smuggled), list)).toEqual([expect.stringMatching(/^src\/components\/SubTerminalNotice\.tsx:\d+: insert is "refused in a connection" but passes userSend$/)]);

    // A writer reached another way: an alias, or the command's name in a variable.
    const aliased = mutate(tree, "src/components/SubTerminalNotice.tsx",
      "  const insert = async () => {",
      "  const w = writePty;\n  const insert = async () => {");
    expect(problems(scan(aliased), list)).toEqual([expect.stringMatching(/^src\/components\/SubTerminalNotice\.tsx:\d+: writePty is used other than by a call$/)]);
    const named = mutate(tree, "src/components/SubTerminalNotice.tsx",
      "  const insert = async () => {",
      "  const cmd = \"write_pty\";\n  const insert = async () => {");
    expect(problems(scan(named), list)).toEqual([expect.stringMatching(/^src\/components\/SubTerminalNotice\.tsx:\d+: "write_pty" is named other than as invoke's command$/)]);
  });
});
