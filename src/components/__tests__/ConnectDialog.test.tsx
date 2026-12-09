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
    expect(calls("devtools_save")[0]).toEqual({
      conn: { id: "", name: "staging", kind: "Ssh", host: "web2", port: 2200, user: "deploy", jump: "", forwards: ["5432:db:5432", "6379:cache:6379"], identity: "" },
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
