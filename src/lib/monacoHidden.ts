/**
 * Monaco's `setHiddenAreas` (story CT1's "Changes only" folding), through one
 * typed wrapper: the method exists on the code editor but is not in Monaco
 * 0.55.1's public typings. When it is missing, or throws, nothing is folded.
 */

/** A range of whole lines, as Monaco's IRange. */
export interface LineArea {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

interface HasHiddenAreas {
  setHiddenAreas?: (ranges: LineArea[]) => void;
}

/** Hides `areas` (an empty list shows every line). Whether it was applied. */
export function setHiddenAreas(editor: unknown, areas: LineArea[]): boolean {
  const ed = editor as HasHiddenAreas | null | undefined;
  if (!ed || typeof ed.setHiddenAreas !== "function") return false;
  try {
    ed.setHiddenAreas(areas);
    return true;
  } catch {
    return false;
  }
}
