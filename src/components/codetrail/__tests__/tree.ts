import { expect } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

type Scope = Pick<typeof screen, "findByRole">;

/** Story CT5b: a repository's treeitem in the Code trail explorer, expanded. */
export async function repoItem(name: string, scope: Scope = screen): Promise<HTMLElement> {
  const item = await scope.findByRole("treeitem", { name });
  if (item.getAttribute("aria-expanded") === "false") fireEvent.click(item);
  return item;
}

/**
 * Story CT14: clicks the row `find` gives. A status landing just after the find
 * can redraw the tree and leave that row detached, where a click does nothing
 * (seen on CI's slower runners): the row is found again then.
 */
export async function clickRow(find: () => Promise<HTMLElement>): Promise<HTMLElement> {
  for (let tries = 0; ; tries++) {
    const row = await find();
    if (row.isConnected || tries === 10) {
      fireEvent.click(row);
      return row;
    }
  }
}

/**
 * Story CT14: Enter on the row `find` gives, focused first. As with clickRow, a
 * row redrawn just after the find is detached and takes neither the focus nor
 * the key, so it is found again.
 */
export async function pressRow(find: () => Promise<HTMLElement>, key: string): Promise<HTMLElement> {
  for (let tries = 0; ; tries++) {
    const row = await find();
    if (row.isConnected) row.focus();
    if ((row.isConnected && document.activeElement === row) || tries === 10) {
      fireEvent.keyDown(row, { key });
      return row;
    }
  }
}

/**
 * Story CT14: Esc until the dialog is gone. The dialog listens for Esc from an
 * effect, so on a slow runner the first Esc can land before it does.
 */
export async function escapeDialog(): Promise<void> {
  await screen.findByRole("dialog", {}, { timeout: 3000 });
  await waitFor(() => {
    if (screen.queryByRole("dialog")) fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  }, { timeout: 3000 });
}

/** Story CT14: a click on a file pops it out; tests that read the view behind it close the dialog first. */
export const dismissPop = escapeDialog;
