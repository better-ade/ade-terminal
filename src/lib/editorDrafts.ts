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

/** Run a tab's save. Its draft is then based on what was written, even if the tab has left the front meanwhile. */
export async function saveDraft(tabId: string, text: string, write: () => Promise<unknown>): Promise<void> {
  const saving = write().then(() => {
    const draft = drafts.get(tabId);
    if (draft && draft.text !== text) {
      drafts.set(tabId, { ...draft, base: text });
    } else if (draft) {
      drafts.delete(tabId);
      // The tab may be in the background, with no editor mounted to put its unsaved dot out.
      window.dispatchEvent(new CustomEvent("editor-dirty-change", { detail: { tabId, isDirty: false } }));
    }
  });
  saves.set(tabId, saving);
  try {
    await saving;
  } finally {
    if (saves.get(tabId) === saving) saves.delete(tabId);
  }
}

/** Wait for a tab's running save, whether it works or not, so that a read after it sees the saved file. */
export const saveSettled = async (tabId: string): Promise<void> => {
  await saves.get(tabId)?.catch(() => {});
};
