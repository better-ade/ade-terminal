import JSZip from "jszip";

/**
 * Story CT21: .pptx and .xlsx fixtures, built in the test with JSZip. Only the
 * parts SlidesView and SheetView read are written: no [Content_Types].xml,
 * themes or layouts.
 */

const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const NS_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** XML-escapes text for an element's content or an attribute. */
export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function rels(list: { id: string; target: string; external?: boolean }[]): string {
  return `${HEAD}<Relationships xmlns="${NS_REL}">${list
    .map((r) => `<Relationship Id="${r.id}" Type="x" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`)
    .join("")}</Relationships>`;
}

export interface FixtureSlide {
  /** The slide's part under ppt/slides/, e.g. "slide2.xml". */
  file: string;
  /** Each paragraph's text (one a:t run each). */
  paras?: string[];
  /** Pictures, each a file under ppt/media/ that the slide's a:blip embeds. */
  pictures?: { name: string; bytes: Uint8Array }[];
}

/**
 * A .pptx whose presentation lists `slides` in the order given; the zip holds
 * the slide parts in `zipOrder` (default: the order given).
 */
export async function pptx(slides: FixtureSlide[], zipOrder?: string[]): Promise<string> {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", `${HEAD}<p:presentation xmlns:p="${NS_P}" xmlns:r="${NS_R}" xmlns:a="${NS_A}">`
    + `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join("")}</p:sldIdLst>`
    + `</p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", rels(slides.map((s, i) => ({ id: `rId${i + 2}`, target: `slides/${s.file}` }))));
  const order = zipOrder ?? slides.map((s) => s.file);
  for (const file of order) {
    const s = slides.find((x) => x.file === file)!;
    const paras = (s.paras ?? []).map((t) => `<p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p></p:txBody></p:sp>`);
    const pics = (s.pictures ?? []).map((_, j) =>
      `<p:pic><p:blipFill><a:blip r:embed="rIdPic${j}"/></p:blipFill></p:pic>`);
    zip.file(`ppt/slides/${s.file}`, `${HEAD}<p:sld xmlns:p="${NS_P}" xmlns:a="${NS_A}" xmlns:r="${NS_R}">`
      + `<p:cSld><p:spTree>${paras.join("")}${pics.join("")}</p:spTree></p:cSld></p:sld>`);
    if (s.pictures?.length) {
      zip.file(`ppt/slides/_rels/${s.file}.rels`, rels(s.pictures.map((p, j) => ({ id: `rIdPic${j}`, target: `../media/${p.name}` }))));
      for (const p of s.pictures) zip.file(`ppt/media/${p.name}`, p.bytes);
    }
  }
  return zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 1 } });
}

/** A cell: a shared string (by index), a number, an inline string or a formula with its cached value. */
export type FixtureCell =
  | { ref: string; shared: number }
  | { ref: string; num: string }
  | { ref: string; inline: string }
  | { ref: string; formula: string; cached: string };

function cellXml(c: FixtureCell): string {
  if ("shared" in c) return `<c r="${c.ref}" t="s"><v>${c.shared}</v></c>`;
  if ("inline" in c) return `<c r="${c.ref}" t="inlineStr"><is><t>${esc(c.inline)}</t></is></c>`;
  if ("formula" in c) return `<c r="${c.ref}"><f>${esc(c.formula)}</f><v>${esc(c.cached)}</v></c>`;
  return `<c r="${c.ref}"><v>${c.num}</v></c>`;
}

/** The sheetData XML of rows of cells; each row's number comes from its first cell. */
export function sheetXml(rows: FixtureCell[][]): string {
  const body = rows.map((cells) => {
    const r = /\d+$/.exec(cells[0].ref)![0];
    return `<row r="${r}">${cells.map(cellXml).join("")}</row>`;
  }).join("");
  return `${HEAD}<worksheet xmlns="${NS_S}" xmlns:r="${NS_R}"><sheetData>${body}</sheetData></worksheet>`;
}

/** A .xlsx with `sheets` in the workbook's order and the shared strings given. */
export async function xlsx(sheets: { name: string; xml: string }[], shared: string[] = []): Promise<string> {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `${HEAD}<workbook xmlns="${NS_S}" xmlns:r="${NS_R}"><sheets>${sheets
    .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", rels(sheets.map((_, i) => ({ id: `rId${i + 1}`, target: `worksheets/sheet${i + 1}.xml` }))));
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, s.xml));
  if (shared.length) {
    zip.file("xl/sharedStrings.xml", `${HEAD}<sst xmlns="${NS_S}" count="${shared.length}" uniqueCount="${shared.length}">${shared
      .map((t) => `<si><t>${esc(t)}</t></si>`).join("")}</sst>`);
  }
  return zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 1 } });
}

/** The 8-byte PNG signature and a little more: enough to tell the bytes apart. */
export const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** Base64 of `bytes`, to compare an image's data: URL with. */
export function b64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Records the name of each zip entry that is read (decompressed) from now on,
 * through JSZip's ZipObject#internalStream, which every read goes through.
 * Returns the list and a restore function.
 */
export function watchReads(): { names: string[]; restore: () => void } {
  const probe = new JSZip().file("probe", "x").file("probe")!;
  const proto = Object.getPrototypeOf(probe) as { internalStream: (this: { name: string }, type: string) => unknown };
  const original = proto.internalStream;
  const names: string[] = [];
  proto.internalStream = function (this: { name: string }, type: string) {
    names.push(this.name);
    return original.call(this, type);
  };
  return { names, restore: () => { proto.internalStream = original; } };
}
