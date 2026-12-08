import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Story CT17: the docked Code trail is always stacked; the Code trail tab
 * stays side by side. jsdom has no container queries, so these read
 * `CodeTrail.css` as text. (CT11's divider tests went with the divider, story
 * CT19.)
 */

const REPO = resolve(__dirname, "../../../..");
const CSS = readFileSync(resolve(REPO, "src/components/codetrail/CodeTrail.css"), "utf8");
/** The docked panel's query: always true there (story CT17; it held at 700 px or less before). */
const PANEL_QUERY = "@container ct-panel (min-width: 0px)";
const STACKED_CSS = CSS.slice(CSS.indexOf(PANEL_QUERY));
const SIDE_CSS = CSS.slice(0, CSS.indexOf(PANEL_QUERY));

describe("CT17: the docked Code trail is always stacked", () => {
  it("ct17_stacked_any_width: the panel's query has no width limit and makes the tab a column", () => {
    expect(CSS.indexOf(PANEL_QUERY)).toBeGreaterThan(-1);
    expect(STACKED_CSS).toMatch(/^@container ct-panel \(min-width: 0px\) \{\s*\.ct-tab \{ flex-direction: column; \}/);
    expect(CSS).not.toMatch(/@container ct-panel \(max-width/);
  });

  it("ct17_tab_side_by_side: outside the panel's query the tab is not a column (the Code trail tab stays side by side)", () => {
    expect(SIDE_CSS).toMatch(/\.ct-tab \{ display: flex;/);
    expect(SIDE_CSS).not.toMatch(/\.ct-tab \{[^}]*flex-direction: column/);
  });
});
