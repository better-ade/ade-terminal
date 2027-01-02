/**
 * Unsaved text of editor tabs, by tab id. Only the active tab is mounted, so without this an editor's unsaved
 * edits are lost when another tab comes to the front. In memory only; dropped when the tab is saved or closed.
 */
const drafts = new Map<string, string>();

export const getDraft = (tabId: string): string | undefined => drafts.get(tabId);
export const keepDraft = (tabId: string, text: string): void => void drafts.set(tabId, text);
export const dropDraft = (tabId: string): void => void drafts.delete(tabId);
