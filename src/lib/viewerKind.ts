/**
 * Which renderer a file gets in the file tab.
 *
 * Kept out of the components so the dispatch can be unit-tested without a DOM.
 * "text" is the fallback, so any unrecognised file still opens in Monaco.
 * "none" (story CT21): an office format no viewer reads; the Code trail
 * pop-out says so.
 */

export type ViewerKind = "pdf" | "docx" | "slides" | "sheet" | "image" | "video" | "markdown" | "html" | "none" | "text";

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

// Formats a webview can usually play; one it can't shows a message (VideoView).
const VIDEO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
};

// Story CT21: legacy and other office formats with no viewer here.
const NO_PREVIEW = new Set(["ppt", "xls", "doc", "key", "numbers", "pages", "odp", "ods", "odt"]);

/** Lowercased extension of a path, or "" when there is none. */
export function fileExt(path: string): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  // dot === 0 is a dotfile (".gitignore"), not an extension.
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function viewerKind(path: string): ViewerKind {
  const ext = fileExt(path);
  if (ext === "pdf") return "pdf";
  // Legacy binary .doc is not docx: mammoth can't read it (story CT21: "none").
  if (ext === "docx") return "docx";
  if (ext === "pptx") return "slides";
  if (ext === "xlsx") return "sheet";
  if (ext in IMAGE_MIME) return "image";
  if (ext in VIDEO_MIME) return "video";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (NO_PREVIEW.has(ext)) return "none";
  return "text";
}

/** Kinds shown read-only from the file's bytes; there is no text source to edit. */
export function isBinaryKind(kind: ViewerKind): boolean {
  return kind === "pdf" || kind === "docx" || kind === "slides" || kind === "sheet" || kind === "image" || kind === "video";
}

/** Kinds with both a rendered view and an editable source view. */
export function hasRenderedView(kind: ViewerKind): boolean {
  return kind === "markdown" || kind === "html";
}

/** MIME type for an image data: URL. */
export function imageMime(path: string): string {
  return IMAGE_MIME[fileExt(path)] ?? "application/octet-stream";
}

/** MIME type for a video Blob. */
export function videoMime(path: string): string {
  return VIDEO_MIME[fileExt(path)] ?? "application/octet-stream";
}
