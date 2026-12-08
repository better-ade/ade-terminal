import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Story AW1: `startAdeWeb`, on unless the user turned it off. The store reads
 * localStorage when its module is first evaluated, so each case loads a fresh
 * copy over what it saved.
 */

const SETTINGS_KEY = "better-terminal-settings";

const load = async () => (await import("../settingsStore")).useSettingsStore;

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe("aw1_default_on", () => {
  it("aw1_default_on: a fresh settings store has startAdeWeb on", async () => {
    expect((await load()).getState().startAdeWeb).toBe(true);
  });

  it("aw1_default_on: settings saved before AW1, with no startAdeWeb, read it as on", async () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ themeId: "precision-dark", fontSize: 15, askOnNewTab: true }));
    const store = await load();
    expect(store.getState().fontSize).toBe(15);
    expect(store.getState().startAdeWeb).toBe(true);
  });

  it("aw1_default_on: a stored false stays false", async () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 15, startAdeWeb: false }));
    expect((await load()).getState().startAdeWeb).toBe(false);
  });

  it("aw1_default_on: setStartAdeWeb saves the choice, and a new load keeps it", async () => {
    (await load()).getState().setStartAdeWeb(false);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).startAdeWeb).toBe(false);
    vi.resetModules();
    expect((await load()).getState().startAdeWeb).toBe(false);
  });
});
