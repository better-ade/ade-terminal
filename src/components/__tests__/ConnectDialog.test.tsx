import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * Story DT1: the Connect dialog. It lists saved sessions, then hosts from
 * ~/.ssh/config; opening one adds a tab on that connection. Its form checks
 * what the backend's `check` would refuse before calling save, and shows the
 * backend's message when save fails anyway. The backend is faked.
 */

const backend = vi.hoisted(() => ({
  calls: [] as Array<[string, Record<string, unknown>]>,
  list: [] as unknown[],
  saveError: null as string | null,
  picked: null as string | null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown> = {}) => {
    backend.calls.push([command, args]);
    switch (command) {
      case "devtools_list":
        return backend.list;
      case "devtools_save":
        if (backend.saveError) throw backend.saveError;
        return { ...(args.conn as object), id: "c-00000000000000aa" };
      case "devtools_delete":
        return null;
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => backend.picked) }));

vi.mock("../../hooks/useTerminal", () => ({ getPtyCwd: vi.fn(async () => null), destroyInstance: vi.fn(), detachInstance: vi.fn() }));

import ConnectDialog from "../ConnectDialog";
import { useTabStore } from "../../stores/tabStore";

const SAVED = {
  id: "c-0123456789abcdef",
  name: "Prod web",
  kind: "Ssh",
  host: "web1.example.com",
  port: 2222,
  user: "deploy",
  jump: "",
  forwards: [],
  identity: "",
};
const FROM_CONFIG = { id: "ssh-config:bastion", name: "bastion", kind: "Ssh", host: "bastion", port: null, user: "", jump: "", forwards: [], identity: "" };

const calls = (command: string) => backend.calls.filter(([c]) => c === command).map(([, args]) => args);
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });

beforeEach(() => {
  backend.calls.length = 0;
  backend.list = [SAVED, FROM_CONFIG];
  backend.saveError = null;
  backend.picked = null;
  useTabStore.setState({ tabs: [], activeTabId: "", closedTabs: [] });
});

describe("dt1_connect_reachable", () => {
  it("dt1_connect_reachable: opening a saved session calls addTab(name, undefined, { connection: id })", async () => {
    const addTab = vi.spyOn(useTabStore.getState(), "addTab");
    const onClose = vi.fn();
    render(<ConnectDialog onClose={onClose} />);
    fireEvent.click(await screen.findByRole("option", { name: /Prod web/ }));
    expect(addTab).toHaveBeenCalledWith("Prod web", undefined, { connection: "c-0123456789abcdef" });
    expect(onClose).toHaveBeenCalledOnce();
    addTab.mockRestore();
  });

  it("dt1_connect_reachable: a host from ~/.ssh/config is marked, has no Edit, and opens with Enter", async () => {
    const addTab = vi.spyOn(useTabStore.getState(), "addTab");
    render(<ConnectDialog onClose={vi.fn()} />);
    const row = await screen.findByRole("option", { name: /bastion/ });
    expect(row.textContent).toContain("from ~/.ssh/config");
    expect(row.querySelector("button")).toBeNull();
    expect(screen.getByRole("option", { name: /Prod web/ }).querySelector("button")).not.toBeNull();
    // The filter narrows the list to bastion; Enter opens it.
    type("Filter", "bast");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(field("Filter"), { key: "Enter" });
    expect(addTab).toHaveBeenCalledWith("bastion", undefined, { connection: "ssh-config:bastion" });
    addTab.mockRestore();
  });

  it("dt1_connect_reachable: delete asks once, then deletes", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await screen.findByRole("option", { name: /Prod web/ });
    fireEvent.click(screen.getByRole("button", { name: "Delete Prod web" }));
    expect(calls("devtools_delete")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    await waitFor(() => expect(calls("devtools_delete")).toEqual([{ id: "c-0123456789abcdef" }]));
  });
});

describe("dt1_form_checks", () => {
  const newForm = async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await screen.findByRole("option", { name: /Prod web/ });
    fireEvent.click(screen.getByRole("button", { name: "New connection" }));
    type("Name", "staging");
  };
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

  it("dt1_form_checks: refuses a host starting with '-' before calling save", async () => {
    await newForm();
    type("Host", "-oProxyCommand=touch x");
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^Host:/);
    expect(calls("devtools_save")).toEqual([]);
  });

  it("dt1_form_checks: refuses a port of 0 or 65536 before calling save", async () => {
    await newForm();
    type("Host", "web2");
    for (const port of ["0", "65536"]) {
      type("Port", port);
      save();
      expect(screen.getByRole("alert").textContent).toMatch(/^Port:/);
    }
    expect(calls("devtools_save")).toEqual([]);
  });

  it("dt1_form_checks: a good form is saved as a connection, forwards one per line", async () => {
    await newForm();
    type("Host", " web2 ");
    type("Port", "2200");
    type("User", "deploy");
    type("Port forwards", "5432:db:5432\n\n6379:cache:6379\n");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    // Story DT2: every field is sent, blank where SSH has none, and a password op (keep).
    expect(calls("devtools_save")[0]).toEqual({
      conn: {
        id: "", name: "staging", kind: "Ssh", host: "web2", port: 2200, user: "deploy", jump: "", forwards: ["5432:db:5432", "6379:cache:6379"], identity: "",
        database: "", tls: "Default", path: "", readonly: false, hasPassword: false,
      },
      password: { op: "keep" },
    });
  });

  it("dt1_form_checks: when save fails, it shows the backend's message", async () => {
    backend.saveError = "Identity file: must be a full path, starting with /.";
    await newForm();
    type("Host", "web2");
    save();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Identity file: must be a full path, starting with /."));
    expect(screen.getByLabelText("Host")).toBeTruthy();
  });
});

/**
 * Story DT1c: Escape in the New or Edit form goes back to the list, as Cancel
 * does, rather than closing the dialog and dropping the form. Escape in the
 * list closes the dialog, as before.
 */
describe("dt1c_escape_leaves_the_form", () => {
  const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  const inForm = () => screen.queryByLabelText("Host") !== null;

  it("dt1c_escape_leaves_the_form: Escape in the New form shows the list; Escape again closes", async () => {
    const onClose = vi.fn();
    render(<ConnectDialog onClose={onClose} />);
    await screen.findByRole("option", { name: /Prod web/ });
    fireEvent.click(screen.getByRole("button", { name: "New connection" }));
    type("Name", "staging");
    field("Name").focus();
    escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(inForm()).toBe(false);
    expect(screen.getByRole("heading").textContent).toBe("Connect");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(calls("devtools_save")).toEqual([]);
    escape();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("dt1c_escape_leaves_the_form: Escape in the Edit form saves nothing and leaves no stale error", async () => {
    const onClose = vi.fn();
    render(<ConnectDialog onClose={onClose} />);
    await screen.findByRole("option", { name: /Prod web/ });
    fireEvent.click(screen.getByRole("button", { name: "Edit Prod web" }));
    type("Host", "-oProxyCommand=touch x");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toMatch(/^Host:/);
    escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(inForm()).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls("devtools_save")).toEqual([]);
  });
});

/**
 * Story DT2: PostgreSQL, MySQL and SQLite connections. Each kind shows only its
 * fields. The password field is never filled in; save sends keep, set or
 * forget, and the field is empty again once save returns.
 */
describe("dt2_form_password", () => {
  const PG = {
    id: "c-00000000000000b1", name: "Orders", kind: "Postgres", host: "db.local", port: 5432, user: "app", jump: "", forwards: [], identity: "",
    database: "orders", tls: "Require", path: "", readonly: false, hasPassword: true,
  };
  const MY = { ...PG, id: "c-00000000000000b2", name: "Shop", kind: "Mysql", port: 3307, database: "shop", tls: "Default", hasPassword: false };
  const LITE = { ...PG, id: "c-00000000000000b3", name: "Local app", kind: "Sqlite", host: "", port: null, user: "", database: "", tls: "Default", path: "/data/app.db", readonly: true, hasPassword: false };
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const has = (label: string) => screen.queryByLabelText(label) !== null;
  const kind = (value: string) => fireEvent.change(screen.getByLabelText("Kind"), { target: { value } });
  const editPg = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Edit Orders" }));
  };

  beforeEach(() => {
    backend.list = [SAVED, PG, MY, LITE];
  });

  it("dt2_form_password: each kind shows only its own fields", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New connection" }));
    const ssh = ["Host", "Port", "User", "Jump host", "Port forwards", "Identity file"];
    const db = ["Host", "Port", "User", "Database", "TLS", "Password"];
    const lite = ["Database file", "Read-only"];
    const all = [...new Set([...ssh, ...db, ...lite])];
    const shows = (wanted: string[]) => all.forEach((label) => expect([label, has(label)]).toEqual([label, wanted.includes(label)]));
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("Ssh");
    shows(ssh);
    kind("Postgres");
    shows(db);
    expect(field("Port").placeholder).toBe("5432");
    kind("Mysql");
    shows(db);
    expect(field("Port").placeholder).toBe("3306");
    kind("Sqlite");
    shows(lite);
    expect(screen.getByRole("button", { name: "Browse" })).toBeTruthy();
    // A new connection has no saved password, so nothing to forget.
    kind("Postgres");
    expect(has("Forget password")).toBe(false);
  });

  it("dt2_form_password: the password field is a password field, empty even with a saved one", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await editPg();
    const pw = field("Password");
    expect(pw.type).toBe("password");
    expect(pw.getAttribute("autocomplete")).toBe("off");
    expect(pw.value).toBe("");
    expect(pw.placeholder).toBe("Saved; type to replace");
    expect(has("Forget password")).toBe(true);
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("Postgres");
    expect((screen.getByLabelText("TLS") as HTMLSelectElement).value).toBe("Require");
    expect(field("Database").value).toBe("orders");
  });

  it("dt2_form_password: save sends keep for a blank field, set with the typed value, forget when ticked", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    const conn = { ...PG };
    await editPg();
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    expect(calls("devtools_save")[0]).toEqual({ conn, password: { op: "keep" } });

    await editPg();
    type("Password", " s3cret pw ");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(2));
    expect(calls("devtools_save")[1]).toEqual({ conn, password: { op: "set", value: " s3cret pw " } });

    await editPg();
    type("Password", "typed then forgotten");
    fireEvent.click(screen.getByLabelText("Forget password"));
    expect(field("Password").disabled).toBe(true);
    expect(field("Password").value).toBe("");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(3));
    expect(calls("devtools_save")[2]).toEqual({ conn, password: { op: "forget" } });
  });

  // Review M17: the kind select keeps the typed text in the draft; a kind with no password never sends it.
  it("dt2_form_password: a password typed for Postgres is never sent once the kind is SSH or SQLite", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    const typed = "typed for postgres";
    const sent = (i: number) => calls("devtools_save")[i] as { conn: { kind: string }; password?: { op: string } };
    await editPg();
    type("Password", typed);
    kind("Ssh");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    expect(sent(0).conn.kind).toBe("Ssh");
    expect(sent(0).password ?? { op: "keep" }).toEqual({ op: "keep" });

    await editPg();
    type("Password", typed);
    kind("Sqlite");
    type("Database file", "/data/orders.db");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(2));
    expect(sent(1).conn.kind).toBe("Sqlite");
    expect(sent(1).password ?? { op: "keep" }).toEqual({ op: "keep" });
    expect(JSON.stringify(calls("devtools_save"))).not.toContain(typed);
  });

  it("dt2_form_password: the field is empty again once save returns, saved or refused", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    backend.saveError = "Password: the keychain could not save it, so nothing was saved: locked";
    await editPg();
    type("Password", "first try");
    save();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(backend.saveError));
    expect(field("Password").value).toBe("");
    backend.saveError = null;
    type("Password", "second try");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(2));
    expect(calls("devtools_save")[1].password).toEqual({ op: "set", value: "second try" });
    await editPg();
    expect(field("Password").value).toBe("");
  });

  it("dt2_form_password: the list shows each kind's icon and user@host/db, or the file name", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    const row = (name: RegExp) => screen.findByRole("option", { name });
    const pg = await row(/Orders/);
    expect(pg.querySelector("small")!.textContent).toBe("app@db.local/orders");
    expect((await row(/Shop/)).querySelector("small")!.textContent).toBe("app@db.local:3307/shop");
    expect((await row(/Local app/)).querySelector("small")!.textContent).toBe("app.db");
    const icons = ["Prod web", "Orders", "Shop", "Local app"].map((n) => screen.getByRole("option", { name: new RegExp(n) }).querySelector(".new-tab-icon")!.textContent);
    expect(new Set(icons).size).toBe(4);
  });

  it("dt2_form_password: SQLite gets a file from Browse and Read-only, with no password", async () => {
    backend.picked = "/Users/me/data/app.db";
    render(<ConnectDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New connection" }));
    kind("Sqlite");
    fireEvent.click(screen.getByRole("button", { name: "Browse" }));
    await waitFor(() => expect(field("Database file").value).toBe("/Users/me/data/app.db"));
    fireEvent.click(screen.getByLabelText("Read-only"));
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    expect(calls("devtools_save")[0]).toEqual({
      conn: {
        id: "", name: "", kind: "Sqlite", host: "", port: null, user: "", jump: "", forwards: [], identity: "",
        database: "", tls: "Default", path: "/Users/me/data/app.db", readonly: true, hasPassword: false,
      },
      password: { op: "keep" },
    });
  });

  it("dt2_form_password: refuses what the backend would, before calling save", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New connection" }));
    kind("Postgres");
    for (const database of ["-c", "host=evil", "postgresql://x", "a b"]) {
      type("Database", database);
      save();
      expect(screen.getByRole("alert").textContent).toMatch(/^Database:/);
    }
    type("Database", "orders");
    type("User", "-o");
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^User:/);
    kind("Sqlite");
    for (const path of ["", "app.db", "/data/a\tb.db"]) {
      type("Database file", path);
      save();
      expect(screen.getByRole("alert").textContent).toMatch(/^Database file:/);
    }
    expect(calls("devtools_save")).toEqual([]);
  });
});

describe("dt3_form", () => {
  const REDIS = {
    id: "c-00000000000000c1", name: "Cache", kind: "Redis", host: "cache.local", port: 6380, user: "app", jump: "", forwards: [], identity: "",
    database: "2", tls: "Verify", path: "", readonly: false, hasPassword: true,
  };
  const LOCAL = { ...REDIS, id: "c-00000000000000c2", name: "Local cache", host: "", port: 6379, user: "", database: "", tls: "Default", hasPassword: false };
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const has = (label: string) => screen.queryByLabelText(label) !== null;
  const kind = (value: string) => fireEvent.change(screen.getByLabelText("Kind"), { target: { value } });
  const newRedis = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "New connection" }));
    kind("Redis");
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("Redis");
  };

  beforeEach(() => {
    backend.list = [SAVED, REDIS, LOCAL];
  });

  it("dt3_form: the Redis kind shows only its fields", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await newRedis();
    const all = ["Host", "Port", "User", "Jump host", "Port forwards", "Identity file", "Database", "TLS", "Password", "Database file", "Read-only"];
    const redis = ["Host", "Port", "User", "Database", "TLS", "Password"];
    all.forEach((label) => expect([label, has(label)]).toEqual([label, redis.includes(label)]));
    expect(field("Port").placeholder).toBe("6379");
    expect(field("Database").placeholder).toBe("0");
    // TLS is a switch: off, or redis-cli's --tls, which checks the certificate chain but not the host name.
    expect(field("TLS").type).toBe("checkbox");
    expect(field("TLS").checked).toBe(false);
    expect(field("TLS").closest("label")?.textContent).toBe("TLS (checks the certificate chain, not the host name)");
    expect(field("Password").type).toBe("password");
    // A new connection has no saved password, so nothing to forget.
    expect(has("Forget password")).toBe(false);
  });

  it("dt3_form: a new Redis connection sends only its fields, TLS on as Verify, and its password as set", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await newRedis();
    type("Host", "cache.local");
    type("Port", "6380");
    type("User", "app");
    type("Database", "2");
    fireEvent.click(screen.getByLabelText("TLS"));
    type("Password", "redis pw");
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    expect(calls("devtools_save")[0]).toEqual({
      conn: {
        id: "", name: "", kind: "Redis", host: "cache.local", port: 6380, user: "app", jump: "", forwards: [], identity: "",
        database: "2", tls: "Verify", path: "", readonly: false, hasPassword: false,
      },
      password: { op: "set", value: "redis pw" },
    });
  });

  it("dt3_form: editing one shows TLS on and an empty password field; TLS off and Forget are sent", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Cache" }));
    expect(field("TLS").checked).toBe(true);
    expect(field("Password").value).toBe("");
    expect(field("Password").placeholder).toBe("Saved; type to replace");
    expect(field("Database").value).toBe("2");
    fireEvent.click(screen.getByLabelText("TLS"));
    fireEvent.click(screen.getByLabelText("Forget password"));
    save();
    await waitFor(() => expect(calls("devtools_save")).toHaveLength(1));
    expect(calls("devtools_save")[0]).toEqual({ conn: { ...REDIS, tls: "Default" }, password: { op: "forget" } });
  });

  it("dt3_form: the database box refuses a non-number before save", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    await newRedis();
    type("Host", "cache.local");
    for (const database of ["abc", "-1", "10000", "2 --pipe", "1.5", "+1"]) {
      type("Database", database);
      save();
      expect([database, screen.getByRole("alert").textContent]).toEqual([database, "Database: must be a whole number from 0 to 9999."]);
    }
    type("Database", "2");
    type("Host", "-x");
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^Host:/);
    type("Host", "cache.local");
    type("User", "--eval");
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^User:/);
    expect(calls("devtools_save")).toEqual([]);
  });

  it("dt3_form: the list shows app@cache.local:6380/2", async () => {
    render(<ConnectDialog onClose={vi.fn()} />);
    const row = (name: RegExp) => screen.findByRole("option", { name });
    expect((await row(/^Cache/)).querySelector("small")!.textContent).toBe("app@cache.local:6380/2");
    // Port 6379, no user, no host and no database: redis-cli's defaults.
    expect((await row(/Local cache/)).querySelector("small")!.textContent).toBe("localhost");
    const icon = (name: RegExp) => screen.getByRole("option", { name }).querySelector(".new-tab-icon")!.textContent;
    expect(icon(/^Cache/)).not.toBe(icon(/Prod web/));
  });
});
