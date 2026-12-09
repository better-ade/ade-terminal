import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTabStore } from "../stores/tabStore";
import { useEscapeToClose } from "./useEscapeToClose";

/** A saved connection, `devtools::Conn` (story DT1, `.ade/context/saved-connections.md`). */
export interface Conn {
  id: string;
  name: string;
  kind: "Ssh";
  host: string;
  port: number | null;
  user: string;
  jump: string;
  forwards: string[];
  identity: string;
}

/** The id prefix of a host read from ~/.ssh/config: listed, never edited here. */
const FROM_SSH_CONFIG = "ssh-config:";

/** The form, as typed. */
interface Draft {
  id: string;
  name: string;
  host: string;
  port: string;
  user: string;
  jump: string;
  forwards: string;
  identity: string;
}

const BLANK: Draft = { id: "", name: "", host: "", port: "", user: "", jump: "", forwards: "", identity: "" };

const toDraft = (c: Conn): Draft => ({
  id: c.id,
  name: c.name,
  host: c.host,
  port: c.port == null ? "" : String(c.port),
  user: c.user,
  jump: c.jump,
  forwards: c.forwards.join("\n"),
  identity: c.identity,
});

const toConn = (d: Draft): Conn => ({
  id: d.id,
  name: d.name.trim(),
  kind: "Ssh",
  host: d.host.trim(),
  port: d.port.trim() === "" ? null : Number(d.port.trim()),
  user: d.user.trim(),
  jump: d.jump.trim(),
  forwards: d.forwards.split("\n").map((f) => f.trim()).filter(Boolean),
  identity: d.identity.trim(),
});

const HOST = /^[A-Za-z0-9._:%@[\]-]*$/;
const FORWARD = /^[A-Za-z0-9._:[\]]*$/;

/** One value that reaches ssh: never option-like, and only these characters. */
function plain(label: string, value: string, allowed: RegExp, chars: string): string | null {
  if (value.startsWith("-")) return `${label}: can't start with "-".`;
  if (!allowed.test(value)) return `${label}: only letters, digits and ${chars} are allowed.`;
  return null;
}

/**
 * What the backend's `check` would refuse, said the same way, so the form
 * says it before saving. The backend checks again; its word is final.
 */
function formError(d: Draft): string | null {
  const c = toConn(d);
  if (!c.host) return "Host: required.";
  const host = plain("Host", c.host, HOST, ". _ : % @ [ ] -");
  if (host) return host;
  if (d.port.trim() !== "" && !(/^\d+$/.test(d.port.trim()) && c.port! >= 1 && c.port! <= 65535)) return "Port: must be 1 to 65535.";
  const rest = [plain("User", c.user, HOST, ". _ : % @ [ ] -"), plain("Jump host", c.jump, HOST, ". _ : % @ [ ] -")]
    .concat(c.forwards.map((f) => plain("Port forward", f, FORWARD, ". _ : [ ]")))
    .find(Boolean);
  if (rest) return rest;
  if (/[\u0000-\u001f\u007f]/.test(c.identity)) return "Identity file: can't hold a control character.";
  if (c.identity && !c.identity.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(c.identity)) return "Identity file: must be a full path, starting with /.";
  return null;
}

/** `user@host:port`, as the list shows it. */
const target = (c: Conn) => `${c.user ? `${c.user}@` : ""}${c.host}${c.port && c.port !== 22 ? `:${c.port}` : ""}`;

/**
 * Connect (story DT1): saved SSH sessions, then the hosts in ~/.ssh/config.
 * Opening one adds a tab that runs it; New and Edit save a session.
 */
export default function ConnectDialog({ onClose }: { onClose: () => void }) {
  const addTab = useTabStore((s) => s.addTab);
  const [list, setList] = useState<Conn[] | null>(null);
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Conn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cancelForm = () => { setError(null); setDraft(null); };
  // In the form, Escape is Cancel: back to the list (story DT1c).
  useEscapeToClose(() => (draft ? cancelForm() : onClose()));

  const load = useCallback(async () => {
    try {
      setList(await invoke<Conn[]>("devtools_list"));
    } catch (e) {
      setList([]);
      setError(String(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (list ?? []).filter((c) => !q || c.name.toLowerCase().includes(q) || target(c).toLowerCase().includes(q));
  }, [list, filter]);

  const openConn = (c: Conn) => {
    addTab(c.name, undefined, { connection: c.id });
    onClose();
  };

  const save = async () => {
    if (!draft || saving) return;
    const refused = formError(draft);
    if (refused) {
      setError(refused);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await invoke<Conn>("devtools_save", { conn: toConn(draft) });
      setDraft(null);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (c: Conn) => {
    setDeleting(null);
    try {
      await invoke("devtools_delete", { id: c.id });
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const edit = (d: Draft) => {
    setError(null);
    setDeleting(null);
    setDraft(d);
  };

  const input = (label: string, key: keyof Draft, placeholder = "") => (
    <label className="connect-field">
      <span>{label}</span>
      <input
        aria-label={label}
        value={draft![key]}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => setDraft({ ...draft!, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="contracts-panel-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="contracts-panel new-tab-dialog connect-dialog" role="dialog" aria-label="Connect">
        <div className="contracts-panel__header">
          <h2>{draft ? (draft.id ? "Edit connection" : "New connection") : "Connect"}</h2>
          <span className="contracts-panel__root" />
          <button className="contracts-panel__close" onClick={onClose} aria-label="Close" title="Close (Esc)">✕</button>
        </div>
        {draft ? (
          <form
            className="connect-form"
            autoComplete="off"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
          >
            {input("Name", "name", "The tab's name")}
            {input("Host", "host", "web1.example.com")}
            {input("Port", "port", "22")}
            {input("User", "user")}
            {input("Jump host", "jump", "user@bastion")}
            <label className="connect-field">
              <span>Port forwards</span>
              <textarea
                aria-label="Port forwards"
                value={draft.forwards}
                placeholder={"5432:db.internal:5432\none per line"}
                spellCheck={false}
                rows={2}
                onChange={(e) => setDraft({ ...draft, forwards: e.target.value })}
              />
            </label>
            {input("Identity file", "identity", "/Users/you/.ssh/id_ed25519")}
            {error && <div className="integrations-msg" data-kind="error" role="alert">{error}</div>}
            <div className="connect-actions">
              <button type="button" className="ig-btn" onClick={cancelForm}>Cancel</button>
              <button type="submit" className="ig-btn" data-primary disabled={saving}>Save</button>
            </div>
          </form>
        ) : (
          <>
            <div className="connect-top">
              <input
                aria-label="Filter"
                placeholder="Filter"
                autoFocus
                value={filter}
                spellCheck={false}
                onChange={(e) => { setFilter(e.target.value); setCursor(0); }}
                onKeyDown={(e) => {
                  const n = shown.length;
                  if (e.key === "ArrowDown" && n) { e.preventDefault(); setCursor((c) => (c + 1) % n); }
                  else if (e.key === "ArrowUp" && n) { e.preventDefault(); setCursor((c) => (c - 1 + n) % n); }
                  else if (e.key === "Enter" && shown[cursor]) { e.preventDefault(); openConn(shown[cursor]); }
                }}
              />
              <button className="ig-btn" aria-label="New connection" onClick={() => edit(BLANK)}>New…</button>
            </div>
            <ul className="new-tab-list" role="listbox" aria-label="Connections">
              {shown.map((c, i) => {
                const fromConfig = c.id.startsWith(FROM_SSH_CONFIG);
                return (
                  <li key={c.id} role="option" aria-selected={cursor === i} onMouseEnter={() => setCursor(i)} onClick={() => openConn(c)} title={target(c)}>
                    <span className="new-tab-icon" aria-hidden="true">⇄</span>
                    <span className="new-tab-main">
                      <b>{c.name}</b>
                      <small>{fromConfig ? `${target(c)} · from ~/.ssh/config` : target(c)}</small>
                    </span>
                    {!fromConfig && (
                      <span className="connect-row-actions">
                        <button className="ig-btn" aria-label={`Edit ${c.name}`} onClick={(e) => { e.stopPropagation(); edit(toDraft(c)); }}>Edit</button>
                        <button className="ig-btn" aria-label={`Delete ${c.name}`} onClick={(e) => { e.stopPropagation(); setDeleting(c); }}>Delete</button>
                      </span>
                    )}
                  </li>
                );
              })}
              {list && list.length === 0 && <li className="new-tab-heading" aria-hidden="true">No saved sessions, and no hosts in ~/.ssh/config</li>}
            </ul>
            {deleting && (
              <div className="connect-confirm" role="group" aria-label="Confirm delete">
                <span>Delete {deleting.name}?</span>
                <button className="ig-btn" onClick={() => setDeleting(null)}>Cancel</button>
                <button className="ig-btn" data-primary onClick={() => void remove(deleting)}>Yes, delete</button>
              </div>
            )}
            {error && <div className="integrations-msg" data-kind="error" role="alert">{error}</div>}
          </>
        )}
      </div>
    </div>
  );
}
