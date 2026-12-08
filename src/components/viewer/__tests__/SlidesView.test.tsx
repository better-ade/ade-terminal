import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";

/**
 * Story CT21: slides and sheets show in the app
 * (`_bmad-output/initiative-light-db-source/CT21-slides-and-sheets-show-in-the-app.md`).
 * Each describe is one acceptance criterion, named as the story names it. The
 * .pptx fixtures are built here with JSZip (officeFixtures.ts).
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
vi.mock("../../editor/monacoSetup", () => ({}));

import { invoke } from "@tauri-apps/api/core";
import SlidesView from "../SlidesView";
import EditorTab from "../../EditorTab";
import { useTabStore } from "../../../stores/tabStore";
import { b64, PNG_BYTES, pptx, watchReads, xlsx, sheetXml } from "./officeFixtures";

const MiB = 1024 * 1024;

/** Each slide shown, in order: its heading and its paragraphs' text. */
function shownSlides(): { heading: string; texts: string[] }[] {
  return screen.getAllByRole("region", { name: /^Slide \d+$/ }).map((section) => ({
    heading: within(section).getByRole("heading").textContent ?? "",
    texts: Array.from(section.querySelectorAll("p")).map((p) => p.textContent ?? ""),
  }));
}

let reads: ReturnType<typeof watchReads> | null = null;
afterEach(() => { reads?.restore(); reads = null; });

describe("ct21_slides_in_order", () => {
  it("ct21_slides_in_order: two slides whose files are named in the reverse of the presentation's order show as Slide 1 and Slide 2 in the presentation's order, each with its text", async () => {
    // The presentation lists slide2.xml first; the zip holds slide1.xml first.
    const data = await pptx(
      [{ file: "slide2.xml", paras: ["Opening words"] }, { file: "slide1.xml", paras: ["Closing words", "Thanks"] }],
      ["slide1.xml", "slide2.xml"],
    );
    render(<SlidesView data={data} />);
    await screen.findByRole("region", { name: "Slide 2" }, { timeout: 3000 });
    expect(shownSlides()).toEqual([
      { heading: "Slide 1", texts: ["Opening words"] },
      { heading: "Slide 2", texts: ["Closing words", "Thanks"] },
    ]);
  });
});

describe("ct21_slide_picture", () => {
  it("ct21_slide_picture: a slide's PNG shows as an image of type image/png; a picture of a type imageMime doesn't know is not shown", async () => {
    const data = await pptx([{
      file: "slide1.xml",
      paras: ["With a picture"],
      pictures: [{ name: "image1.png", bytes: PNG_BYTES }, { name: "image2.emf", bytes: new Uint8Array([1, 2, 3]) }],
    }]);
    render(<SlidesView data={data} />);
    const slide = await screen.findByRole("region", { name: "Slide 1" }, { timeout: 3000 });
    const imgs = within(slide).getAllByRole("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toBe(`data:image/png;base64,${b64(PNG_BYTES)}`);
  });
});

describe("ct21_caps (slides)", () => {
  it("ct21_caps: entries past 50 MB unzipped show \"Too large to preview\" and the reading stops", async () => {
    // Two 26 MB pictures: each fits alone, the two together pass 50 MB.
    const big = new Uint8Array(26 * MiB);
    const data = await pptx([
      { file: "slide1.xml", paras: ["One"], pictures: [{ name: "big1.png", bytes: big }] },
      { file: "slide2.xml", paras: ["Two"], pictures: [{ name: "big2.png", bytes: big }] },
      { file: "slide3.xml", paras: ["Three"] },
    ]);
    reads = watchReads();
    render(<SlidesView data={data} />);
    const note = await screen.findByText("Too large to preview", {}, { timeout: 45000 });
    expect(note.closest('[role="status"]')).not.toBeNull();
    // The second picture was being read when the total passed 50 MB; nothing after it was.
    expect(reads.names).toContain("ppt/media/big1.png");
    expect(reads.names).toContain("ppt/media/big2.png");
    expect(reads.names).not.toContain("ppt/slides/slide3.xml");
    expect(reads.names[reads.names.length - 1]).toBe("ppt/media/big2.png");
    expect(screen.queryByText("Three")).toBeNull();
  }, 60000);

  it("ct21_caps: a presentation of 201 slides shows the first 200 and the note; the 201st is not read", async () => {
    const slides = Array.from({ length: 201 }, (_, i) => ({ file: `slide${i + 1}.xml`, paras: [`Text of ${i + 1}`] }));
    const data = await pptx(slides);
    reads = watchReads();
    render(<SlidesView data={data} />);
    await screen.findByRole("region", { name: "Slide 200" }, { timeout: 45000 });
    expect(screen.getAllByRole("region", { name: /^Slide \d+$/ })).toHaveLength(200);
    expect(screen.getByText("Showing the first 200 slides of 201.")).toBeTruthy();
    expect(screen.queryByText("Text of 201")).toBeNull();
    expect(reads.names).not.toContain("ppt/slides/slide201.xml");
  }, 60000);
});

describe("ct21_text_is_text", () => {
  it("ct21_text_is_text: slide text <img src=x onerror=alert(1)> shows literally; no img element comes from it", async () => {
    const payload = "<img src=x onerror=alert(1)>";
    const data = await pptx([{ file: "slide1.xml", paras: [payload, "<b>bold?</b>"] }]);
    const { container } = render(<SlidesView data={data} />);
    const slide = await screen.findByRole("region", { name: "Slide 1" }, { timeout: 3000 });
    expect(within(slide).getByText(payload).textContent).toBe(payload);
    expect(within(slide).getByText("<b>bold?</b>")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });
});

describe("ct21_bad_file", () => {
  it("ct21_bad_file: a .pptx that is not a zip shows \"Can't read this file\"", async () => {
    render(<SlidesView data={btoa("This is plain text, not a zip.")} />);
    const note = await screen.findByText("Can't read this file", {}, { timeout: 3000 });
    expect(note.closest('[role="status"]')).not.toBeNull();
  });

  it("ct21_bad_file: a zip with no presentation in it (a workbook named .pptx) says the same", async () => {
    const data = await xlsx([{ name: "Sheet1", xml: sheetXml([[{ ref: "A1", num: "1" }]]) }]);
    render(<SlidesView data={data} />);
    expect(await screen.findByText("Can't read this file", {}, { timeout: 3000 })).toBeTruthy();
  });
});

describe("ct21_file_tab", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    useTabStore.setState({ tabs: [], activeTabId: "" });
    useTabStore.getState().addTab();
  });

  it("ct21_file_tab: the file tab (EditorTab) shows a .pptx through SlidesView, from its bytes", async () => {
    const data = await pptx([{ file: "slide1.xml", paras: ["From the file tab"] }]);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "read_file_base64") return data;
      throw new Error(`unexpected command: ${cmd}`);
    });
    const tabId = useTabStore.getState().activeTabId;
    render(<EditorTab tabId={tabId} filePath="/r/deck.pptx" />);
    const slide = await screen.findByRole("region", { name: "Slide 1" }, { timeout: 3000 });
    expect(within(slide).getByText("From the file tab")).toBeTruthy();
    expect(vi.mocked(invoke).mock.calls).toEqual([["read_file_base64", { path: "/r/deck.pptx" }]]);
    // Not the text editor.
    await waitFor(() => expect(screen.queryByTestId("monaco-stub")).toBeNull());
  });
});
