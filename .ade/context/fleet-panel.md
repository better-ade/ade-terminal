# Fleet panel size (story FV1)

- localStorage key `ade-fleet-panel`, value `{ [windowLabel]: { width, height } }` in whole CSS pixels. The window label is Tauri's (`main`, a detached window's own); `main` outside Tauri.
- In `PERSISTED_KEYS` (`src/lib/persistence.ts`), so it survives a restart. Not in the sync `SHARED_KEYS`: a size belongs to this machine's screen.
- Written on the end of a resize drag, read-modify-write so each window keeps its own entry. A malformed entry reads as nothing saved.
- With nothing saved the panel opens at 80% of the window, capped at 1200 x 900, at least 560 wide (never wider than the window). Any size is fitted to the window: at least 560 x 240, at most the window.
- The timeline range follows the width: 15 minutes at 560 or less, linear to 60 minutes at 1200 and wider, whole minutes; always 60 in full screen. Helpers in `src/lib/fleetPanelSize.ts`.
