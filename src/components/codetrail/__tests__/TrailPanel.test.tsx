import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import TrailPanel from "../TrailPanel";
import { keyboardClaimed, __resetKeyboardOwners } from "../../../lib/keyboardOwner";

// The trail's list loads its own data; the claim is all this test is about.
vi.mock("../CodeTrailTab", () => ({ default: ({ tabId }: { tabId: string }) => <button>{`trail ${tabId}`}</button> }));

afterEach(() => __resetKeyboardOwners());

describe("ct7_width_and_keys: the trail's keyboard claim (review 2026-12-03)", () => {
  it("ct7_width_and_keys: switching to another tab's trail releases the claim, even with no blur", () => {
    const { container, rerender } = render(<TrailPanel tabId="a" folder="/p/a" />);
    const panel = container.querySelector(".ct-panel") as HTMLElement;
    act(() => panel.focus());
    expect(keyboardClaimed()).toBe(true);
    // The tab switch remounts the list (keyed by tab) and drops its focused node; WebKit fires no blur.
    rerender(<TrailPanel tabId="b" folder="/p/b" />);
    expect(keyboardClaimed()).toBe(false);
  });

  it("ct7_width_and_keys: focus moving inside the panel keeps the claim", () => {
    const { container, getByRole } = render(<TrailPanel tabId="a" folder="/p/a" />);
    act(() => (container.querySelector(".ct-panel") as HTMLElement).focus());
    act(() => getByRole("button").focus());
    expect(keyboardClaimed()).toBe(true);
  });
});
