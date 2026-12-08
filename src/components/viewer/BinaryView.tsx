import { lazy, Suspense, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { viewerKind } from "../../lib/viewerKind";
import ImageView from "./ImageView";
import { Centered, Status } from "./shared";

// pdf.js and mammoth are heavy; load them only when a PDF or .docx is opened.
const PdfView = lazy(() => import("./PdfView"));
const DocxView = lazy(() => import("./DocxView"));
const VideoView = lazy(() => import("./VideoView"));
// Story CT21: JSZip with them, only when a .pptx or .xlsx is opened.
const SlidesView = lazy(() => import("./SlidesView"));
const SheetView = lazy(() => import("./SheetView"));

/** Videos over this are never read: the bytes cross IPC as base64 (story MV1). */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/**
 * Read-only view of a file rendered from its bytes: PDF, .docx, .pptx, .xlsx,
 * image or video.
 * A reload (only `reloadKey` changes) keeps the current view on screen until
 * the new bytes arrive; another `path` starts from "Loading…".
 */
export default function BinaryView({ path, reloadKey }: { path: string; reloadKey: number }) {
  const kind = viewerKind(path);
  // What was read, and for which path: a previous file's bytes never show.
  const [read, setRead] = useState<{ path: string; data?: string; error?: string; tooLarge?: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // A video's size is checked first, so a huge file is never read.
      if (kind === "video") {
        const size = await invoke<number>("file_size", { path });
        if (size > MAX_VIDEO_BYTES) return { path, tooLarge: size };
      }
      return { path, data: await invoke<string>("read_file_base64", { path }) };
    })()
      .then((r) => { if (!cancelled) setRead(r); })
      .catch((e) => { if (!cancelled) setRead({ path, error: String(e) }); });
    return () => { cancelled = true; };
  }, [path, reloadKey, kind]);

  const current = read && read.path === path ? read : null;
  if (current?.error !== undefined) {
    return <Status>Can't open {path.split("/").pop() || path}: {current.error}</Status>;
  }
  if (current?.tooLarge !== undefined) {
    return <Status>Too large to preview ({Math.round(current.tooLarge / (1024 * 1024))} MB)</Status>;
  }
  if (current?.data === undefined) return <Centered>Loading…</Centered>;
  const data = current.data;
  if (kind === "image") return <ImageView path={path} data={data} />;
  return (
    <Suspense fallback={<Centered>Loading viewer…</Centered>}>
      {kind === "pdf" ? <PdfView data={data} />
        : kind === "video" ? <VideoView path={path} data={data} />
        : kind === "slides" ? <SlidesView data={data} />
        : kind === "sheet" ? <SheetView data={data} />
        : <DocxView data={data} />}
    </Suspense>
  );
}
