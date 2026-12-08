import { expect } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

type Scope = Pick<typeof screen, "findByRole">;

/** Story CT5b: a repository's treeitem in the Code trail explorer, expanded. */
export async function repoItem(name: string, scope: Scope = screen): Promise<HTMLElement> {
  const item = await scope.findByRole("treeitem", { name });
  if (item.getAttribute("aria-expanded") === "false") fireEvent.click(item);
  return item;
}

/** Story CT14: a click on a file pops it out; tests that read the view behind it close the dialog first. */
export async function dismissPop(): Promise<void> {
  await screen.findByRole("dialog");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}
