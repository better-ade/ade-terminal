---
type: story
title: "TB1: the tab bar opens the scratch pad and the vault"
parent: ""
covers: []
after: [FC1]
assignee: ""
specialist: frontend
risk: low
hitl: false
---

# TB1: the tab bar opens the scratch pad and the vault

Status: **Approved** (2026-12-19). After the 0.46.0 fresh install the owner said "i still don't see the secret vault scratch pad", then "og" to writing this story, then "ok" to building it. Not built.

Risk: **low**. Two buttons that call actions which already exist. No new IPC command, file write or secret handling:
the vault button only opens the existing Integrations panel on its Secrets tab.
- Review: none beyond the verification command.
- Verification: the command in `docs/architecture.md`.

## Today (origin/main ac36ae4, release 0.46.0)
- **No button opens either feature.** Only a shortcut or the command palette does:
  - Scratch pad: ⌘J (`src/lib/shortcuts.ts:41`, `scratchpad: { key: "j" }`), or ⌘P → "Toggle Scratchpad". App.tsx
    holds the toggle as a callback (`toggleScratchpad`, `src/App.tsx:312`). No window event reaches it, so another
    component can't open the scratch pad.
  - Vault: ⌘⇧I opens Integrations (`shortcuts.ts:54`); the person then clicks "Secrets". ⌘P → "Secrets: Vault (system
    keychain)" dispatches `open-secrets`, which App.tsx maps to `setIntegrations("secrets")` (`src/App.tsx:256`).
- The tab bar's right end holds icon buttons that dispatch window events:

`src/components/TabBar.tsx:410-418`
```tsx
      <button
        className="tabbar-icon-btn"
        onClick={() => window.dispatchEvent(new CustomEvent("toggle-changes"))}
        title={`Changes (${shortcutLabel("changes")})`}
        aria-label="Changes"
      >
```

`src/App.tsx:251-264`
```tsx
    const toggles: [string, () => void][] = [
      ["toggle-zoom-pane", toggleZoom],
      ...
      ["open-secrets", () => setIntegrations("secrets")],
      ...
      ["toggle-changes", toggleChanges],
      ["toggle-artifacts", toggleArtifacts],
    ];
```

## Change
1. **A `toggle-scratchpad` window event** in `src/App.tsx` that calls the existing `toggleScratchpad`.
   `toggleScratchpad` is declared at line 312, after the `toggles` effect (line 249). Naming it in that effect's
   dependency array would hit the `const` temporal dead zone at render, so add a small effect right after the
   callback instead:

```diff
   const toggleScratchpad = useCallback(() => {
     ...
   }, []);
+
+  // Story TB1: the tab bar's Scratch pad button.
+  useEffect(() => {
+    window.addEventListener("toggle-scratchpad", toggleScratchpad);
+    return () => window.removeEventListener("toggle-scratchpad", toggleScratchpad);
+  }, [toggleScratchpad]);
```

2. **Two tab bar buttons**, right after "Changes" and before "Keyboard shortcuts", in the same `tabbar-icon-btn`
   style, each with a 15 px line icon:
   - **Scratch pad**: dispatches `toggle-scratchpad`. `aria-label="Scratch pad"`, title `Scratch pad (⌘J)`, built
     from `shortcutLabel("scratchpad")`. Icon: a note page.
   - **Vault**: dispatches `open-secrets`. `aria-label="Secrets vault"`, title `Secrets vault (⌘⇧I, then Secrets)`,
     built from `shortcutLabel("integrations")`. Icon: a key.

```diff
       <button
         className="tabbar-icon-btn"
         onClick={() => window.dispatchEvent(new CustomEvent("toggle-changes"))}
         ...
       </button>
+
+      <button
+        className="tabbar-icon-btn"
+        onClick={() => window.dispatchEvent(new CustomEvent("toggle-scratchpad"))}
+        title={`Scratch pad (${shortcutLabel("scratchpad")})`}
+        aria-label="Scratch pad"
+      >
+        {/* note-page icon */}
+      </button>
+
+      <button
+        className="tabbar-icon-btn"
+        onClick={() => window.dispatchEvent(new CustomEvent("open-secrets"))}
+        title={`Secrets vault (${shortcutLabel("integrations")}, then Secrets)`}
+        aria-label="Secrets vault"
+      >
+        {/* key icon */}
+      </button>
```

## Acceptance criteria (`src/components/__tests__/TabBar.panelButtons.test.tsx`, `src/__tests__/App.scratchpadEvent.test.tsx`)
1. **scratch_pad_button_dispatches**: Clicking the button named "Scratch pad" dispatches one `toggle-scratchpad`
   window event.
2. **vault_button_dispatches**: Clicking the button named "Secrets vault" dispatches one `open-secrets` window event.
3. **titles_name_the_shortcut**: The two titles contain `shortcutLabel("scratchpad")` and
   `shortcutLabel("integrations")`.
4. **order_in_the_bar**: The right-hand buttons read, in order: Changes, Scratch pad, Secrets vault, Keyboard
   shortcuts, then Settings.
5. **app_listens_for_toggle_scratchpad**: With App mounted, a `toggle-scratchpad` event opens a closed scratch pad;
   after unmount, the listener is removed. If mounting App in a test is heavier than this story warrants, the builder
   may cover the wiring with a unit test of the `toggles` list instead and say so.

## Decisions (coordinator defaults; the owner can change them)
- **In the tab bar**, next to the other panel buttons, so they're visible at all times. Not in the shortcuts bar,
  which the person can collapse.
- **The vault button opens Integrations on Secrets**, through the existing `open-secrets` event. No new vault screen.
- **Not in this story:** changing the scratch pad's first-run state, the vault's contents, or any shortcut.

## Verification record
2026-12-19, the reviewer, on 38042ce (branch tb1-tab-bar-opens-scratch-pad-and-vault, vs origin/main). Each line run from the repo root; each exit 0:
1. `npx tsc --noEmit`: exit 0, no output.
2. `npm test`: exit 0. Test Files 205 passed (205); Tests 1800 passed (1800); no unhandled error (the known `destroyInstance` flake did not appear).
3. `cd src-tauri && cargo test`: exit 0. 597 passed in the lib, 3 ignored; the other suites all ok.
4. `cd relay && cargo test`: exit 0. all suites ok.
5. `cd mobile && npx tsc --noEmit && npx jest`: exit 0. tsc clean; Test Suites 1 passed; Tests 6 passed.
6. `cd src-tauri && cargo check -p ade-hook`: exit 0.
7. `cd src-tauri && cargo test -p ade-hook`: exit 0. 102 passed + 9 passed.
8. `npm run perf:check`: exit 0. startup JS 886245 bytes (budget 942581).

Criteria, each with a test that ran and asserts it:
1. scratch_pad_button_dispatches: TabBar.panelButtons.test.tsx (counts one `toggle-scratchpad` on click).
2. vault_button_dispatches: TabBar.panelButtons.test.tsx (one `open-secrets`).
3. titles_name_the_shortcut: TabBar.panelButtons.test.tsx (exact titles built from shortcutLabel).
4. order_in_the_bar: TabBar.panelButtons.test.tsx (the five buttons adjacent and in order).
5. app_listens_for_toggle_scratchpad: App.scratchpadEvent.test.tsx (App mounted; the event reopens a closed pad; every added listener is removed on unmount).

Diff vs origin/main stays in the story: App.tsx (one effect), TabBar.tsx (two buttons), two test files, the story file, and a two-line contract note in `.ade/context/thoughts-pad.md`. No finding. Done.
