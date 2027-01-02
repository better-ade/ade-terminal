/**
 * Unsaved text of editor tabs, by tab id. Only the active tab is mounted, so without this an editor's unsaved
 * edits are lost when another tab comes to the front. In memory only; dropped when the tab is saved or closed.
 */
export interface Draft {
  text: string;
  /** The file's text these edits started from: when the disk no longer matches it, someone else changed the file. */
  base: string;
}

const drafts = new Map<string, Draft>();
const saves = new Map<string, Promise<unknown>>();

export const getDraft = (tabId: string): Draft | undefined => drafts.get(tabId);
export const keepDraft = (tabId: string, draft: Draft): void => void drafts.set(tabId, draft);
export const dropDraft = (tabId: string): void => void drafts.delete(tabId);

/** Whether a tab's save is still running. Until it ends, text equal to the old file is unsaved too. */
export const isSaving = (tabId: string): boolean => saves.has(tabId);

/**
 * Run a tab's save, after any earlier one, so the last save is the one on disk. Its draft is then based on what was
 * written, even if the tab has left the front meanwhile.
 */
export async function saveDraft(tabId: string, text: string, write: () => Promise<unknown>): Promise<void> {
  const earlier = saves.get(tabId);
  const settle = (written: boolean) => {
    const last = saves.get(tabId) === saving;
    if (last) saves.delete(tabId);
    const draft = drafts.get(tabId);
    if (!draft) return;
    const base = written ? text : draft.base;
    const isDirty = draft.text !== base;
    if (isDirty || !last) drafts.set(tabId, { ...draft, base });
    else drafts.delete(tabId);
    // The tab may be in the background, with no editor mounted to set its unsaved dot.
    if (last) window.dispatchEvent(new CustomEvent("editor-dirty-change", { detail: { tabId, isDirty } }));
  };
  const saving: Promise<void> = (earlier ? earlier.catch(() => {}).then(write) : write()).then(
    () => settle(true),
    (err) => {
      settle(false);
      throw err;
    },
  );
  saves.set(tabId, saving);
  await saving;
}

/** Wait for a tab's running save, whether it works or not, so that a read after it sees the saved file. */
export const saveSettled = async (tabId: string): Promise<void> => {
  await saves.get(tabId)?.catch(() => {});
};
