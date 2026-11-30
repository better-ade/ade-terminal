import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import VideoView from "../VideoView";
import BinaryView from "../BinaryView";

// Story MV1. jsdom has no object URLs, so stand them in and record the calls.
let created: Blob[] = [];
let revoked: string[] = [];

beforeEach(() => {
  created = [];
  revoked = [];
  vi.mocked(invoke).mockReset();
  URL.createObjectURL = vi.fn((b: Blob) => { created.push(b); return `blob:test/${created.length}`; }) as never;
  URL.revokeObjectURL = vi.fn((u: string) => { revoked.push(u); }) as never;
});

afterEach(() => { vi.restoreAllMocks(); });

const video = (c: HTMLElement) => c.querySelector("video") as HTMLVideoElement | null;

describe("VideoView (story MV1)", () => {
  it("video_plays_from_blob", () => {
    const { container, rerender, unmount } = render(<VideoView path="/r/clip.mp4" data="AAAA" />);
    const v = video(container)!;
    expect(v).not.toBeNull();
    expect(v.hasAttribute("controls")).toBe(true);
    expect(v.getAttribute("src")).toBe("blob:test/1");
    expect(v.autoplay).toBe(false);
    expect(v.hasAttribute("autoplay")).toBe(false);
    expect(v.muted).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("video/mp4");
    expect(created[0].size).toBe(3);

    // Another file: the old URL is revoked, the new one has its own type.
    rerender(<VideoView path="/r/clip.webm" data="BBBB" />);
    expect(revoked).toEqual(["blob:test/1"]);
    expect(created[1].type).toBe("video/webm");
    expect(video(container)!.getAttribute("src")).toBe("blob:test/2");

    // Closing the view revokes the current URL.
    unmount();
    expect(revoked).toEqual(["blob:test/1", "blob:test/2"]);
  });

  it("video_unplayable", () => {
    const { container } = render(<VideoView path="/r/clip.mov" data="AAAA" />);
    fireEvent.error(video(container)!);
    expect(screen.getByText("This video format can't be played here")).toBeTruthy();
    expect(video(container)).toBeNull();
  });

  it("video_too_large", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "file_size") return 300 * 1024 * 1024;
      throw new Error(`unexpected ${cmd}`);
    });
    const { container } = render(<BinaryView path="/r/big.mp4" reloadKey={0} />);
    expect(await screen.findByText("Too large to preview (300 MB)")).toBeTruthy();
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).toEqual(["file_size"]);
    expect(video(container)).toBeNull();
  });

  it("a video at the limit is read and played", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "file_size") return 200 * 1024 * 1024;
      if (cmd === "read_file_base64") return "AAAA";
      throw new Error(`unexpected ${cmd}`);
    });
    const { container } = render(<BinaryView path="/r/ok.mp4" reloadKey={0} />);
    // VideoView is lazy (kept out of the startup graph), so give the import time.
    await screen.findByLabelText("ok.mp4", {}, { timeout: 5000 });
    expect(video(container)?.getAttribute("src")).toMatch(/^blob:/);
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).toEqual(["file_size", "read_file_base64"]);
  });
});
