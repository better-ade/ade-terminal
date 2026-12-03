import { useEffect, useRef } from "react";
import CodeTrailTab from "./CodeTrailTab";
import { claimKeyboard } from "../../lib/keyboardOwner";

/**
 * Story CT7: the Code trail docked on a terminal tab's right. Lazy: it, and
 * the trail's code, load only when the trail itself shows. The list and file
 * view are CT9's and CT8's, unchanged (CodeTrailTab).
 *
 * It takes focus (`tabIndex=-1`: a click on a part that takes none focuses
 * the panel) and holds the keyboard while focus is inside, so the next key
 * stays here instead of going to the terminal (useTerminalFocusGuard).
 */
export default function TrailPanel({ tabId, folder, refused }: { tabId: string; folder?: string; refused?: boolean }) {
  const release = useRef<(() => void) | null>(null);
  const drop = () => { release.current?.(); release.current = null; };
  // A tab switch remounts the list and drops its focused node with no blur: release then too.
  useEffect(() => drop, [tabId]);
  return (
    <div
      className="ct-panel"
      tabIndex={-1}
      onFocus={() => { release.current ??= claimKeyboard("code-trail"); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drop(); }}
    >
      {folder ? (
        <CodeTrailTab key={tabId} tabId={tabId} folder={folder} />
      ) : refused ? (
        <p className="ct-panel__note">Code trail is off for this folder</p>
      ) : null}
    </div>
  );
}
