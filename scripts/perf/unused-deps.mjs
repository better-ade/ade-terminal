#!/usr/bin/env node
// Story LW1: the package.json dependencies nothing imports (src/, packages/,
// index.html, vite.config.ts). By hand; prints one name per line, or nothing.
// A CSS-only or side-effect import (`import "pkg"`) counts as a use.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const deps = Object.keys(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies ?? {});
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(m?[jt]sx?|css|html)$/.test(name)) files.push(path);
  }
};
for (const dir of ["src", "packages"]) walk(join(root, dir));
files.push(join(root, "index.html"), join(root, "vite.config.ts"));
const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
for (const dep of deps) {
  if (!new RegExp(`["'\`]${escape(dep)}(/[^"'\`]*)?["'\`]`).test(text)) console.log(dep);
}
