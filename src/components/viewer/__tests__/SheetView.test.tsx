import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

/**
 * Story CT21: slides and sheets show in the app
 * (`_bmad-output/initiative-light-db-source/CT21-slides-and-sheets-show-in-the-app.md`).
 * Each describe is one acceptance criterion, named as the story names it. The
 * .xlsx fixtures are built here with JSZip (officeFixtures.ts).
 */

import SheetView from "../SheetView";
import { sheetXml, xlsx, type FixtureCell } from "./officeFixtures";

/** The shown sheet's table: its header row, then each row, as cell texts. */
function table(): { head: string[]; rows: string[][] } {
  const el = within(screen.getByRole("tabpanel")).getByRole("table");
  const text = (tr: Element) => Array.from(tr.children).map((c) => c.textContent ?? "");
  return {
    head: text(el.querySelector("thead tr")!),
    rows: Array.from(el.querySelectorAll("tbody tr")).map(text),
  };
}

describe("ct21_sheet_table", () => {
  it("ct21_sheet_table: a workbook with two sheets shows two tabs; shared strings, numbers and an inline string land in their cells under A, B headers", async () => {
    const data = await xlsx([
      {
        name: "People",
        xml: sheetXml([
          [{ ref: "A1", shared: 0 }, { ref: "B1", shared: 1 }],
          [{ ref: "A2", shared: 2 }, { ref: "B2", num: "42" }],
          [{ ref: "A3", inline: "Inline words" }, { ref: "B3", formula: "B2*2", cached: "84" }],
        ]),
      },
      {
        name: "Totals",
        xml: sheetXml([[{ ref: "A1", inline: "Sum" }, { ref: "B1", num: "3.5" }]]),
      },
    ], ["Name", "Count", "Ada"]);
    render(<SheetView data={data} />);

    const tabs = await screen.findAllByRole("tab", {}, { timeout: 3000 });
    expect(tabs.map((t) => t.textContent)).toEqual(["People", "Totals"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(table()).toEqual({
      head: ["", "A", "B"],
      rows: [
        ["1", "Name", "Count"],
        ["2", "Ada", "42"],
        // A formula shows its cached value.
        ["3", "Inline words", "84"],
      ],
    });

    fireEvent.click(tabs[1]);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(table()).toEqual({ head: ["", "A", "B"], rows: [["1", "Sum", "3.5"]] });
  });
});

describe("ct21_caps (sheets)", () => {
  it("ct21_caps: a sheet of 6000 rows shows 5000 and the note; a sheet of 250 columns shows 200 and the note", async () => {
    const long: FixtureCell[][] = Array.from({ length: 6000 }, (_, i) => [{ ref: `A${i + 1}`, num: String(i + 1) }]);
    const wide: FixtureCell[][] = [Array.from({ length: 250 }, (_, i) => ({ ref: `${col(i + 1)}1`, num: String(i + 1) }))];
    const data = await xlsx([{ name: "Long", xml: sheetXml(long) }, { name: "Wide", xml: sheetXml(wide) }]);
    render(<SheetView data={data} />);

    await screen.findAllByRole("tab", {}, { timeout: 45000 });
    let shown = table();
    expect(shown.rows).toHaveLength(5000);
    expect(shown.rows[4999]).toEqual(["5000", "5000"]);
    expect(screen.getByText("Showing the first 5,000 rows of 6,000.")).toBeTruthy();
    expect(screen.queryByText("5001")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Wide" }));
    shown = table();
    expect(shown.head).toHaveLength(201);
    expect(shown.head[200]).toBe("GR");
    expect(shown.rows).toEqual([["1", ...Array.from({ length: 200 }, (_, i) => String(i + 1))]]);
    expect(screen.getByText("Showing the first 200 columns of 250.")).toBeTruthy();
    expect(screen.queryByText("Showing the first 5,000 rows of 6,000.")).toBeNull();
  }, 60000);
});

/** Column letters for a 1-based index (1 → A, 27 → AA). */
function col(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
