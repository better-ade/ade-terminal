/**
 * Story PO1: the Preview pops out. A clicked path (`open-preview`) shows in a
 * PopupDialog over the window while the docked Preview panel is closed; while
 * it is open, the click shows there. Dock and Pop out move the file between
 * the two, with its line and its LIVE state.
 *
 * The docked panel and its rule (story CT7, ADR 0033) stay in rightPanel.ts;
 * the pop-out is not a side panel, so opening it closes nothing.
 */
import { create } from "zustand";
import { useRightPanelStore, openExclusive, closePanel, togglePanel } from "./rightPanel";
import { useTabStore } from "../stores/tabStore";

interface PopOutState {
  /** The pop-out is showing. */
  open: boolean;
  /**
   * LIVE as Dock or Pop out left it, for the Preview that mounts next; it
   * takes it once and clears it. Null: a fresh open, which is LIVE.
   */
  carriedLive: boolean | null;
}

export const usePreviewPopOut = create<PopOutState>(() => ({ open: false, carriedLive: null }));

/** What moves with the file between the pop-out and the side panel. */
export interface Handover {
  live: boolean;
  tabId: string;
  path: string;
  /** The editor's cursor, when a code file shows one away from the top. */
  at?: { line: number; col: number };
}

let shown: (() => Handover) | null = null;

/** The Preview on screen (docked or popped out) says what it shows; returns the unregister. */
export function registerShownPreview(get: () => Handover): () => void {
  shown = get;
  return () => {
    if (shown === get) shown = null;
  };
}

/** The LIVE state Dock or Pop out carried, if any. */
export function carriedLive(): boolean | null {
  return usePreviewPopOut.getState().carriedLive;
}

export function clearCarriedLive(): void {
  if (usePreviewPopOut.getState().carriedLive !== null) usePreviewPopOut.setState({ carriedLive: null });
}

function handOver(): Handover | null {
  const h = shown?.() ?? null;
  usePreviewPopOut.setState({ carriedLive: h ? h.live : null });
  return h;
}

/** The line goes over as a fresh reveal, which the next editor lands on once. */
function landLine(h: Handover | null): void {
  if (h?.at && h.path) useTabStore.getState().setPreviewPath(h.tabId, h.path, h.at);
}

/** A clicked path: the side panel shows it when open; otherwise it pops out. */
export function showClickedFile(): void {
  if (useRightPanelStore.getState().preview) openExclusive("preview");
  else usePreviewPopOut.setState({ open: true });
}

/** Esc or ✕: the tab keeps its `previewPath`; Overlay gives focus back. */
export function closePopOut(): void {
  usePreviewPopOut.setState({ open: false });
}

/** Dock: the pop-out's file goes into the side panel, which takes focus; the pop-out closes. */
export function dockPreview(): void {
  const h = handOver();
  usePreviewPopOut.setState({ open: false });
  openExclusive("preview", { focus: true });
  landLine(h);
}

/** Pop out: the side panel's file goes into the pop-out; the side panel closes. */
export function popOutPreview(): void {
  const h = handOver();
  // Focus inside the side panel goes to the terminal first, so closing the
  // pop-out later gives it back there.
  closePanel("preview");
  usePreviewPopOut.setState({ open: true });
  landLine(h);
}

/** ⌘⇧B and the palette: with the pop-out showing, dock it; else toggle the side panel. */
export function togglePreviewPanel(): void {
  if (usePreviewPopOut.getState().open) dockPreview();
  else togglePanel("preview", { focus: true });
}
