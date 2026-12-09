import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story AT1: attach a PDF to a prompt. Paste, a drop from Finder (Tauri's
 * drop event) and the paperclip (the file picker) all attach; a PDF shows a
 * `PDF` chip with its name; send types the app-made paths after the text.
 */

const io = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  writes: [] as string[],
  drop: null as null | ((e: { payload: unknown }) => unknown),
  picked: null as string | string[] | null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    io.calls.push({ cmd, args });
    if (cmd === "write_pty") {
      io.writes.push(new TextDecoder().decode(new Uint8Array(args.data as number[])));
      return null;
    }
    if (cmd === "save_temp_image") return `/home/u/.ade/images/paste-1.${args.extension}`;
    if (cmd === "attach_file") {
      const name = String(args.path).split("/").pop()!;
      return `/home/u/.ade/attachments/2-${name.replace(/[^A-Za-z0-9._-]+/g, "-")}`;
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async (handler: (e: { payload: unknown }) => unknown) => {
      io.drop = handler;
      return () => { io.drop = null; };
    }),
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => io.picked) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readImage: vi.fn() }));
vi.mock("../../hooks/useTerminal", () => ({ isPaneActive: () => false, destroyInstance: vi.fn(), paneBusy: async () => null }));

import { open } from "@tauri-apps/plugin-dialog";
import Scratchpad, { type ScratchpadHandle } from "../Scratchpad";
import { useTabStore, ownViewOnly, type Tab } from "../../stores/tabStore";

const argsOf = (cmd: string) => io.calls.filter((c) => c.cmd === cmd).map((c) => c.args);
const chips = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-attachment]"));

/** The Scratchpad's box, placed at the bottom of an 800 x 700 window. */
function placeScratchpad(root: HTMLElement) {
  const box = root.querySelector("[data-scratchpad]") as HTMLElement;
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 500, left: 0, top: 500, right: 800, bottom: 700, width: 800, height: 200, toJSON: () => ({}),
  } as DOMRect);
}

const drop = (paths: string[], x: number, y: number) =>
  act(async () => { await io.drop!({ payload: { type: "drop", paths, position: { x, y } } }); });

const pasteFile = (target: HTMLElement, file: File) =>
  act(async () => {
    fireEvent.paste(target, { clipboardData: { files: [file], items: [], types: ["Files"], getData: () => "" } });
  });

beforeEach(() => {
  io.calls.length = 0;
  io.writes.length = 0;
  io.drop = null;
  io.picked = null;
  vi.mocked(open).mockClear();
  const a: Tab = { id: "a", name: "Terminal", ...ownViewOnly({ type: "pane", pane: { id: "a1", ptyId: 41 } }, "a1") };
  useTabStore.setState({ tabs: [a], activeTabId: "a", closedTabs: [] });
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("story AT1: attach a PDF", () => {
  it("at1_paste_pdf: a pasted PDF is saved as pdf and shows a PDF chip with its name, no image", async () => {
    const { container } = render(<Scratchpad />);
    const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "Report Q3.pdf", { type: "application/pdf" });
    await pasteFile(screen.getByRole("textbox"), pdf);

    await waitFor(() => expect(chips(container)).toHaveLength(1));
    expect(argsOf("save_temp_image")).toEqual([expect.objectContaining({ extension: "pdf" })]);
    const chip = chips(container)[0];
    expect(within(chip).getByText("PDF")).toBeTruthy();
    expect(within(chip).getByText("Report Q3.pdf")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("at1_drop_from_finder: a drop on the Scratchpad attaches; elsewhere, or a .txt, calls nothing", async () => {
    const { container } = render(<Scratchpad />);
    placeScratchpad(container);
    await waitFor(() => expect(io.drop).toBeTruthy());

    await drop(["/x/Report Q3.pdf"], 400, 100); // above the Scratchpad, on the terminal
    await drop(["/x/notes.txt"], 400, 600);
    await act(async () => { await io.drop!({ payload: { type: "over", position: { x: 400, y: 600 } } }); });
    expect(argsOf("attach_file")).toEqual([]);
    expect(argsOf("save_temp_image")).toEqual([]);
    expect(chips(container)).toHaveLength(0);

    await drop(["/x/Report Q3.pdf"], 400, 600);
    expect(argsOf("attach_file")).toEqual([{ path: "/x/Report Q3.pdf" }]);
    expect(chips(container)).toHaveLength(1);
    expect(within(chips(container)[0]).getByText("PDF")).toBeTruthy();
    expect(within(chips(container)[0]).getByText("Report Q3.pdf")).toBeTruthy();
  });

  it("at1_paperclip: the paperclip picks PDFs and images, attaches each, and a cancel attaches nothing", async () => {
    const { container } = render(<Scratchpad />);
    const clip = screen.getByRole("button", { name: "Attach a PDF or image" });

    io.picked = ["/x/a.pdf", "/x/b.png"];
    await act(async () => { fireEvent.click(clip); });
    await waitFor(() => expect(chips(container)).toHaveLength(2));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      multiple: true,
      filters: [expect.objectContaining({ extensions: ["pdf", "png", "jpg", "jpeg", "gif", "webp"] })],
    }));
    expect(argsOf("attach_file")).toEqual([{ path: "/x/a.pdf" }, { path: "/x/b.png" }]);

    io.picked = null;
    await act(async () => { fireEvent.click(clip); });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(argsOf("attach_file")).toHaveLength(2);
    expect(chips(container)).toHaveLength(2);
  });

  it("at1_send_paths: the terminal gets the text then each path; history keeps the text; the chips clear", async () => {
    localStorage.setItem("ade-scratchpad-draft", "summarise these");
    const ref = createRef<ScratchpadHandle>();
    const { container } = render(<Scratchpad ref={ref} />);
    placeScratchpad(container);
    await waitFor(() => expect(io.drop).toBeTruthy());

    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await pasteFile(screen.getByRole("textbox"), png);
    await waitFor(() => expect(chips(container)).toHaveLength(1));
    await drop(["/x/Report Q3.pdf"], 400, 600);
    expect(chips(container)).toHaveLength(2);

    await act(async () => { await ref.current!.send(); });
    expect(io.writes).toEqual([
      "summarise these /home/u/.ade/images/paste-1.png /home/u/.ade/attachments/2-Report-Q3.pdf\r",
    ]);
    expect(JSON.parse(localStorage.getItem("better-terminal-prompt-history") ?? "[]")).toEqual(["summarise these"]);
    expect(chips(container)).toHaveLength(0);
  });

  it("at1_remove: x on a PDF chip removes it; a send then carries no path", async () => {
    localStorage.setItem("ade-scratchpad-draft", "hello");
    const ref = createRef<ScratchpadHandle>();
    const { container } = render(<Scratchpad ref={ref} />);
    io.picked = ["/x/Report Q3.pdf"];
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Attach a PDF or image" })); });
    await waitFor(() => expect(chips(container)).toHaveLength(1));

    await act(async () => { fireEvent.click(within(chips(container)[0]).getByRole("button", { name: /remove/i })); });
    expect(chips(container)).toHaveLength(0);

    await act(async () => { await ref.current!.send(); });
    expect(io.writes).toEqual(["hello\r"]);
  });
});
