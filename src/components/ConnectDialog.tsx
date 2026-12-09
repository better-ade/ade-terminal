import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useTabStore } from "../stores/tabStore";
import { useEscapeToClose } from "./useEscapeToClose";

export type Kind = "Ssh" | "Postgres" | "Mysql" | "Sqlite" | "Redis";
export type Tls = "Default" | "Require" | "Verify";

/**
 * A saved connection, `devtools::Conn` (stories DT1, DT2 and DT3,
 * `.ade/context/saved-connections.md`). It never holds a password: only
 * `hasPassword`, set by the backend.
 */
export interface Conn {
  id: string;
  name: string;
  kind: Kind;
  host: string;
  port: number | null;
  user: string;
  jump: string;
  forwards: string[];
  identity: string;
  database: string;
  tls: Tls;
  path: string;
  readonly: boolean;
  hasPassword: boolean;
}

/** What save asks of the keychain (story DT2). A blank field is keep. */
type Password = { op: "keep" } | { op: "set"; value: string } | { op: "forget" };

const KINDS: Array<[Kind, string]> = [["Ssh", "SSH"], ["Postgres", "PostgreSQL"], ["Mysql", "MySQL"], ["Sqlite", "SQLite"], ["Redis", "Redis"]];
const ICON: Record<Kind, string> = { Ssh: "⇄", Postgres: "PG", Mysql: "My", Sqlite: "SQ", Redis: "Rd" };
const DEFAULT_PORT: Record<Kind, number | null> = { Ssh: 22, Postgres: 5432, Mysql: 3306, Sqlite: null, Redis: 6379 };
/** A server with a database and a password: PostgreSQL, MySQL and (story DT3) Redis. */
const isDatabase = (k: Kind) => k === "Postgres" || k === "Mysql" || k === "Redis";

/** The id prefix of a host read from ~/.ssh/config: listed, never edited here. */
const FROM_SSH_CONFIG = "ssh-config:";

/** The form, as typed. The password is never filled in from a saved one. */
interface Draft {
  id: string;
  name: string;
  kind: Kind;
  host: string;
  port: string;
  user: string;
  jump: string;
  forwards: string;
  identity: string;
  database: string;
  tls: Tls;
  path: string;
  readonly: boolean;
  hasPassword: boolean;
  password: string;
  forget: boolean;
}

const BLANK: Draft = {
  id: "", name: "", kind: "Ssh", host: "", port: "", user: "", jump: "", forwards: "", identity: "",
  database: "", tls: "Default", path: "", readonly: false, hasPassword: false, password: "", forget: false,
};

const toDraft = (c: Conn): Draft => ({
  ...BLANK,
  id: c.id,
  name: c.name,
  kind: c.kind,
  host: c.host,
  port: c.port == null ? "" : String(c.port),
  user: c.user,
  jump: c.jump ?? "",
  forwards: (c.forwards ?? []).join("\n"),
  identity: c.identity ?? "",
  database: c.database ?? "",
  tls: c.tls ?? "Default",
  path: c.path ?? "",
  readonly: c.readonly ?? false,
  hasPassword: c.hasPassword ?? false,
});

/** The connection to save: only its kind's fields, the others blank. */
const toConn = (d: Draft): Conn => {
  const ssh = d.kind === "Ssh";
  const db = isDatabase(d.kind);
  const sqlite = d.kind === "Sqlite";
  return {
    id: d.id,
    name: d.name.trim(),
    kind: d.kind,
    host: sqlite ? "" : d.host.trim(),
    port: sqlite || d.port.trim() === "" ? null : Number(d.port.trim()),
    user: sqlite ? "" : d.user.trim(),
    jump: ssh ? d.jump.trim() : "",
    forwards: ssh ? d.forwards.split("\n").map((f) => f.trim()).filter(Boolean) : [],
    identity: ssh ? d.identity.trim() : "",
    database: db ? d.database.trim() : "",
    tls: db ? d.tls : "Default",
    path: sqlite ? d.path.trim() : "",
    readonly: sqlite && d.readonly,
    hasPassword: d.hasPassword,
  };
};

/** Forget wins; a typed value is set; a blank field keeps the saved one. */
const passwordOp = (d: Draft): Password =>
  d.forget ? { op: "forget" } : isDatabase(d.kind) && d.password !== "" ? { op: "set", value: d.password } : { op: "keep" };

const HOST = /^[A-Za-z0-9._:%@[\]-]*$/;
const FORWARD = /^[A-Za-z0-9._:[\]]*$/;
const DATABASE = /^[A-Za-z0-9._$-]*$/;
/** A Redis database (story DT3): a whole number from 0 to 9999, or empty for 0. */
const redisDatabase = (value: string) => value === "" || (/^\d+$/.test(value) && Number(value) <= 9999);
const CONTROL = /[\u0000-\u001f\u007f]/;
const absolute = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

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
  if (c.kind === "Sqlite") {
    if (!c.path) return "Database file: required.";
    if (CONTROL.test(c.path)) return "Database file: can't hold a control character.";
    if (!absolute(c.path)) return "Database file: must be a full path, starting with /.";
    return null;
  }
  // A database's host is optional: without one, the program uses its own default.
  if (!c.host && c.kind === "Ssh") return "Host: required.";
  const host = plain("Host", c.host, HOST, ". _ : % @ [ ] -");
  if (host) return host;
  if (d.port.trim() !== "" && !(/^\d+$/.test(d.port.trim()) && c.port! >= 1 && c.port! <= 65535)) return "Port: must be 1 to 65535.";
  const rest = [plain("User", c.user, HOST, ". _ : % @ [ ] -"), plain("Jump host", c.jump, HOST, ". _ : % @ [ ] -")]
    .concat(c.forwards.map((f) => plain("Port forward", f, FORWARD, ". _ : [ ]")))
    .find(Boolean);
  if (rest) return rest;
  if (CONTROL.test(c.identity)) return "Identity file: can't hold a control character.";
  if (c.identity && !absolute(c.identity)) return "Identity file: must be a full path, starting with /.";
  if (c.kind === "Redis") return redisDatabase(c.database) ? null : "Database: must be a whole number from 0 to 9999.";
  return plain("Database", c.database, DATABASE, ". _ $ -");
}

/**
 * As the list shows it: `user@host:port` for SSH, `user@host:port/db` for a
 * database (the port only when it is not the program's default), the file's
 * name for SQLite.
 */
const target = (c: Conn) => {
  if (c.kind === "Sqlite") return (c.path ?? "").split(/[\\/]/).pop() ?? "";
  const port = c.port && c.port !== DEFAULT_PORT[c.kind] ? `:${c.port}` : "";
  const at = `${c.user ? `${c.user}@` : ""}${c.host || (isDatabase(c.kind) ? "localhost" : "")}${port}`;
  return isDatabase(c.kind) && c.database ? `${at}/${c.database}` : at;
};

/**
 * Connect (stories DT1, DT2 and DT3): saved SSH sessions and databases, then the
 * hosts in ~/.ssh/config. Opening one adds a tab that runs it; New and Edit
 * save one. A database password goes to the keychain, never back here.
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
      await invoke<Conn>("devtools_save", { conn: toConn(draft), password: passwordOp(draft) });
      setDraft(null);
      await load();
    } catch (e) {
      setError(String(e));
      // Once save returns, the typed password is gone from the form.
      setDraft((d) => d && { ...d, password: "" });
    } finally {
      setSaving(false);
    }
  };

  const browse = async () => {
    const picked = await open({ multiple: false, directory: false, title: "Database file" });
    if (typeof picked === "string") setDraft((d) => d && { ...d, path: picked });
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

  type TextKey = { [K in keyof Draft]: Draft[K] extends string ? K : never }[keyof Draft];
  const input = (label: string, key: TextKey, placeholder = "") => (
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
            <label className="connect-field">
              <span>Kind</span>
              <select aria-label="Kind" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Kind })}>
                {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            {input("Name", "name", "The tab's name")}
            {draft.kind !== "Sqlite" && (
              <>
                {input("Host", "host", draft.kind === "Ssh" ? "web1.example.com" : "localhost")}
                {input("Port", "port", String(DEFAULT_PORT[draft.kind]))}
                {input("User", "user")}
              </>
            )}
            {draft.kind === "Ssh" && (
              <>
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
              </>
            )}
            {isDatabase(draft.kind) && (
              <>
                {input("Database", "database", draft.kind === "Redis" ? "0" : "")}
                {draft.kind === "Redis" ? (
                  <label className="connect-check">
                    <input
                      type="checkbox"
                      aria-label="TLS"
                      checked={draft.tls !== "Default"}
                      onChange={(e) => setDraft({ ...draft, tls: e.target.checked ? "Verify" : "Default" })}
                    />
                    <span>TLS (checks the certificate chain, not the host name)</span>
                  </label>
                ) : (
                  <label className="connect-field">
                    <span>TLS</span>
                    <select aria-label="TLS" value={draft.tls} onChange={(e) => setDraft({ ...draft, tls: e.target.value as Tls })}>
                      <option value="Default">The program's default</option>
                      <option value="Require">Require</option>
                      <option value="Verify">Require and verify the server</option>
                    </select>
                  </label>
                )}
                <label className="connect-field">
                  <span>Password</span>
                  <input
                    aria-label="Password"
                    type="password"
                    autoComplete="off"
                    value={draft.password}
                    disabled={draft.forget}
                    placeholder={draft.hasPassword ? "Saved; type to replace" : "None saved"}
                    onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                  />
                </label>
                {draft.hasPassword && (
                  <label className="connect-check">
                    <input
                      type="checkbox"
                      aria-label="Forget password"
                      checked={draft.forget}
                      onChange={(e) => setDraft({ ...draft, forget: e.target.checked, password: "" })}
                    />
                    <span>Forget password</span>
                  </label>
                )}
              </>
            )}
            {draft.kind === "Sqlite" && (
              <>
                <div className="connect-field">
                  <span>Database file</span>
                  <div className="connect-file">
                    <input
                      aria-label="Database file"
                      value={draft.path}
                      placeholder="/Users/you/data/app.db"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      onChange={(e) => setDraft({ ...draft, path: e.target.value })}
                    />
                    <button type="button" className="ig-btn" onClick={() => void browse()}>Browse</button>
                  </div>
                </div>
                <label className="connect-check">
                  <input type="checkbox" aria-label="Read-only" checked={draft.readonly} onChange={(e) => setDraft({ ...draft, readonly: e.target.checked })} />
                  <span>Read-only</span>
                </label>
              </>
            )}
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
                  <li key={c.id} role="option" aria-selected={cursor === i} onMouseEnter={() => setCursor(i)} onClick={() => openConn(c)} title={c.kind === "Sqlite" ? c.path : target(c)}>
                    <span className="new-tab-icon" aria-hidden="true" data-kind={c.kind}>{ICON[c.kind] ?? ICON.Ssh}</span>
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
