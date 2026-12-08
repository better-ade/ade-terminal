import JSZip from "jszip";
import { imageMime } from "./viewerKind";

/**
 * Story CT21: reads a .pptx's slides and a .xlsx's sheets from the file's
 * bytes, for SlidesView and SheetView (both lazy, so this module and JSZip
 * stay out of the startup graph).
 *
 * The file is untrusted: XML goes through DOMParser("application/xml") and
 * comes out as plain strings; pictures only for imageMime's types, as base64.
 * Every entry read counts its unzipped bytes against one budget per file;
 * past it the read stops and TooLarge is thrown.
 */

/** The unzipped bytes one file may have read from it, all entries together. */
export const MAX_UNZIPPED_BYTES = 50 * 1024 * 1024;
export const MAX_SLIDES = 200;
export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLS = 200;

/** The entries read passed MAX_UNZIPPED_BYTES. */
export class TooLarge extends Error {}
/** Not a zip, or not the parts this format needs. */
export class Unreadable extends Error {}

/** An open package and what is left of its budget. */
interface Pkg {
  zip: JSZip;
  left: number;
}

// ZipObject#internalStream is in JSZip's API docs but not its typings.
type Streamable = { internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> };

async function openPackage(base64: string): Promise<Pkg> {
  try {
    return { zip: await JSZip.loadAsync(base64, { base64: true }), left: MAX_UNZIPPED_BYTES };
  } catch (e) {
    throw new Unreadable(String(e));
  }
}

/** An entry's bytes, or null when the zip has none by that name. */
function readBytes(pkg: Pkg, name: string): Promise<Uint8Array | null> {
  const file = Object.prototype.hasOwnProperty.call(pkg.zip.files, name) ? pkg.zip.files[name] : null;
  if (!file || file.dir) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let done = false;
    const stream = (file as unknown as Streamable).internalStream("uint8array");
    stream
      .on("data", (chunk) => {
        if (done) return;
        pkg.left -= chunk.length;
        if (pkg.left < 0) {
          // Nothing more is read: this entry stops here, and the caller stops too.
          done = true;
          stream.pause();
          reject(new TooLarge());
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      })
      .on("error", (e) => {
        if (!done) { done = true; reject(new Unreadable(String(e))); }
      })
      .on("end", () => {
        if (done) return;
        done = true;
        const out = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) { out.set(c, at); at += c.length; }
        resolve(out);
      })
      .resume();
  });
}

/** An entry parsed as XML, or null when the zip has none by that name. */
async function readXml(pkg: Pkg, name: string): Promise<Document | null> {
  const bytes = await readBytes(pkg, name);
  if (!bytes) return null;
  const doc = new DOMParser().parseFromString(new TextDecoder("utf-8").decode(bytes), "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) throw new Unreadable(`${name} is not XML`);
  return doc;
}

/** Elements under `root` by local name, in document order, whatever their namespace. */
function els(root: Document | Element, local: string): Element[] {
  return Array.from(root.getElementsByTagNameNS("*", local));
}

/** The first child element of `el` with that local name. */
function child(el: Element, local: string): Element | null {
  for (const c of Array.from(el.children)) if (c.localName === local) return c;
  return null;
}

/** A namespaced attribute by local name: `r:id`, `r:embed` (not a plain `id`). */
function relAttr(el: Element, local: string): string | null {
  for (const a of Array.from(el.attributes)) if (a.localName === local && a.namespaceURI) return a.value;
  return null;
}

/** `target` resolved against the folder `base` ("ppt/slides/"); "/x" is from the package root. */
function resolvePart(base: string, target: string): string {
  const out: string[] = [];
  for (const p of (target.startsWith("/") ? target : base + target).split("/")) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

/** A part's relationships: Id → the zip path of an internal target. */
async function readRels(pkg: Pkg, part: string): Promise<Map<string, string>> {
  const slash = part.lastIndexOf("/") + 1;
  const base = part.slice(0, slash);
  const doc = await readXml(pkg, `${base}_rels/${part.slice(slash)}.rels`);
  const rels = new Map<string, string>();
  for (const r of doc ? els(doc, "Relationship") : []) {
    const id = r.getAttribute("Id");
    const target = r.getAttribute("Target");
    if (!id || !target || r.getAttribute("TargetMode") === "External") continue;
    rels.set(id, resolvePart(base, target));
  }
  return rels;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export interface Slide {
  /** Each paragraph's text, empty ones left out. */
  texts: string[];
  pictures: { mime: string; data: string }[];
}

/** The first MAX_SLIDES slides, in the presentation's order, and how many it has. */
export async function readSlides(base64: string): Promise<{ slides: Slide[]; total: number }> {
  const pkg = await openPackage(base64);
  const pres = await readXml(pkg, "ppt/presentation.xml");
  if (!pres) throw new Unreadable("no ppt/presentation.xml");
  const rels = await readRels(pkg, "ppt/presentation.xml");
  const parts = els(pres, "sldId").map((el) => rels.get(relAttr(el, "id") ?? "") ?? null);
  const slides: Slide[] = [];
  for (const part of parts.slice(0, MAX_SLIDES)) {
    const doc = part ? await readXml(pkg, part) : null;
    if (!part || !doc) {
      slides.push({ texts: [], pictures: [] });
      continue;
    }
    const texts = els(doc, "p")
      .map((p) => els(p, "t").map((t) => t.textContent ?? "").join(""))
      .filter((t) => t.trim() !== "");
    const slideRels = await readRels(pkg, part);
    const pictures: Slide["pictures"] = [];
    for (const blip of els(doc, "blip")) {
      const target = slideRels.get(relAttr(blip, "embed") ?? "");
      const mime = target ? imageMime(target) : null;
      if (!target || !mime || mime === "application/octet-stream") continue;
      const bytes = await readBytes(pkg, target);
      if (bytes) pictures.push({ mime, data: bytesToBase64(bytes) });
    }
    slides.push({ texts, pictures });
  }
  return { slides, total: parts.length };
}

export interface Sheet {
  name: string;
  /** cells[row][col], 0-based, within the caps; a missing one is empty. */
  cells: string[][];
  /** The last row and column (1-based) holding a value, caps or not. */
  lastRow: number;
  lastCol: number;
}

/** Column index (1-based) of a cell reference's letters: "B3" → 2; 0 when it has none. */
function colIndex(ref: string | null): number {
  const letters = ref ? /^[A-Z]+/.exec(ref)?.[0] ?? "" : "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Column letters for a 1-based index: 1 → A, 27 → AA. */
export function colName(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A shared or inline string's text: its runs' `t`, not the phonetic ones (`rPh`). */
function richText(el: Element): string {
  return els(el, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent ?? "").join("");
}

/** A cell as stored: a shared string, an inline string, else its `v` (a formula's cached value). */
function cellValue(cell: Element, strings: string[]): string {
  const type = cell.getAttribute("t");
  if (type === "inlineStr") {
    const is = child(cell, "is");
    return is ? richText(is) : "";
  }
  const v = child(cell, "v")?.textContent ?? "";
  if (type === "s") return strings[Number(v)] ?? "";
  return v;
}

function toSheet(name: string, doc: Document | null, strings: string[]): Sheet {
  const cells: string[][] = [];
  let lastRow = 0;
  let lastCol = 0;
  let r = 0;
  for (const row of doc ? els(doc, "row") : []) {
    r = Number(row.getAttribute("r")) || r + 1;
    let c = 0;
    for (const cell of Array.from(row.children)) {
      if (cell.localName !== "c") continue;
      c = colIndex(cell.getAttribute("r")) || c + 1;
      const value = cellValue(cell, strings);
      if (value === "") continue;
      lastRow = Math.max(lastRow, r);
      lastCol = Math.max(lastCol, c);
      if (r <= MAX_SHEET_ROWS && c <= MAX_SHEET_COLS) (cells[r - 1] ??= [])[c - 1] = value;
    }
  }
  return { name, cells, lastRow, lastCol };
}

/** Each sheet in the workbook's order. */
export async function readWorkbook(base64: string): Promise<Sheet[]> {
  const pkg = await openPackage(base64);
  const book = await readXml(pkg, "xl/workbook.xml");
  if (!book) throw new Unreadable("no xl/workbook.xml");
  const rels = await readRels(pkg, "xl/workbook.xml");
  const shared = await readXml(pkg, "xl/sharedStrings.xml");
  const strings = shared ? els(shared, "si").map(richText) : [];
  const sheets: Sheet[] = [];
  for (const el of els(book, "sheet")) {
    const part = rels.get(relAttr(el, "id") ?? "");
    const doc = part ? await readXml(pkg, part) : null;
    sheets.push(toSheet(el.getAttribute("name") || `Sheet ${sheets.length + 1}`, doc, strings));
  }
  return sheets;
}
