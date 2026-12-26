import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface SecretMeta {
  name: string;
  note: string;
  updatedAt: number;
}

interface Props {
  secrets: SecretMeta[];
  usedBy: (name: string) => string[];
  onReplace: (secret: SecretMeta) => void;
  onDelete: (name: string) => void;
  onNotice: (text: string) => void;
  onError: (text: string | null) => void;
}

/** How long a revealed value stays on screen. */
const REVEAL_MS = 30_000;

interface Revealed {
  name: string;
  value: string;
  from: number;
  until: number;
}

const block = (e: { preventDefault: () => void }) => e.preventDefault();

/**
 * One copy at a time, in press order. `vault_copy` writes the clipboard in Rust,
 * so dropping a late reply (as Reveal does) can't undo its write: the next one
 * is not sent until it is back. Outside the component, so it outlives the tab.
 */
let lastCopy: Promise<unknown> = Promise.resolve();

/**
 * The saved secrets, masked. The only place in the webview that reads a value
 * (`.ade/context/vault-read.md`): one at a time, on a press, held in this
 * component's state and nowhere else, and shown as a text node only.
 */
export default function SecretRows({ secrets, usedBy, onReplace, onDelete, onNotice, onError }: Props) {
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  /** Moves on every mask, so a reply to an earlier press is dropped. */
  const generation = useRef(0);

  const mask = useCallback(() => {
    generation.current += 1;
    setRevealed(null);
  }, []);

  // A tab change or a closed panel unmounts; a changed list may mean a changed value.
  useEffect(() => mask, [mask, secrets]);

  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") mask();
    };
    window.addEventListener("blur", mask);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", mask);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [mask]);

  useEffect(() => {
    if (!revealed) return;
    const timeout = window.setTimeout(mask, revealed.until - Date.now());
    // A sleeping or throttled timer is late: the wall clock decides.
    const clock = window.setInterval(() => {
      const now = Date.now();
      if (now >= revealed.until || now < revealed.from) mask();
    }, 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(clock);
    };
  }, [revealed, mask]);

  const reveal = async (name: string) => {
    mask();
    const mine = generation.current;
    onError(null);
    try {
      const value = await invoke<string>("vault_reveal", { name });
      if (mine !== generation.current) return;
      const from = Date.now();
      setRevealed({ name, value, from, until: from + REVEAL_MS });
    } catch (err) {
      if (mine === generation.current) onError(String(err));
    }
  };

  const copy = async (name: string) => {
    onError(null);
    const run = lastCopy.then(() => invoke("vault_copy", { name }));
    lastCopy = run.catch(() => {});
    try {
      await run;
      onNotice(`Copied ${name}. Clears in 30 s.`);
    } catch (err) {
      onError(String(err));
    }
  };

  return (
    <ul className="vault-list">
      {secrets.map((s) => {
        const users = usedBy(s.name);
        const value = revealed?.name === s.name ? revealed.value : null;
        return (
          <li key={s.name}>
            <code>{s.name}</code>
            {value === null ? (
              <span className="vault-dots" aria-hidden="true">••••••••</span>
            ) : (
              <span className="vault-value" draggable={false} onCopy={block} onCut={block} onDragStart={block}>
                {value}
              </span>
            )}
            <small>
              {s.note ? `${s.note} · ` : ""}
              {users.length ? `used by ${users.join(", ")} · ` : ""}
              saved {new Date(s.updatedAt).toLocaleDateString()}
            </small>
            <button className="ig-link" onClick={() => (value === null ? reveal(s.name) : mask())}>
              {value === null ? "Reveal" : "Hide"}
            </button>
            <button className="ig-link" onClick={() => copy(s.name)}>Copy</button>
            <button className="ig-link" onClick={() => { mask(); onReplace(s); }}>Replace</button>
            <button className="ig-link" data-danger onClick={() => { mask(); onDelete(s.name); }}>Delete</button>
          </li>
        );
      })}
      {secrets.length === 0 && <li className="contracts-empty">No secrets yet. Save API keys and tokens here instead of in .env files or shell profiles.</li>}
    </ul>
  );
}
