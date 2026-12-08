# 0048: Saved connections run the real client in a tab

- Status: Accepted (owner, 2026-12-08), with stories DT1, DT1b, DT2 and DT3. Supersedes ADRs 0043, 0044, 0045 and 0046 and F7's design (`docs/superpowers/specs/2026-11-18-saved-servers-design.md` and `2026-11-18-saved-servers-ux.md`). Contract: `.ade/context/saved-connections.md`.
- Context:
  - F7 "Saved servers (SSH)" was approved on 2026-11-18 and 2026-11-19 and never built.
  - On 2026-12-08 the owner picked option A on the dev tools page: saved connections that open the real client (ssh, psql, mysql, sqlite3, redis-cli) in a terminal tab. DT1 duplicated F7, and the owner picked "DT replaces F7".
- Decision:
  - **One design for every kind.** Rust keeps the connections (`devtools.json`), checks them and builds the client's argument list. `create_pty` runs it, through the login shell on macOS and Linux, directly on Windows. The webview sends only a connection id.
  - **The client owns the session.** Its own password prompt, host-key check and errors show in the tab. ADE judges no hand-over and keeps no remote state.
  - **F7's three guards stay, for every kind (DT1b):** only the user's own keys and sends write to a connection tab; it has no local file links and no local folder.
  - **Passwords (DT2, DT3)** live in the OS keychain, never in the vault or a file, and reach only their own program, in its environment.
- Consequences:
  - Far less to build than F7: no remote terminal table, ending routine, hand-over monitor or second shell quoter, and no `unicode-normalization` crate.
  - Superseded with F7 and kept as history: `saved-servers.md`, `server-panes.md`, and 0046's planned change to the exit event (ADR 0014, `terminal-open.md`), which never landed.
  - The F7 gate in `docs/architecture.md` names only F7 stories, so it gates nothing now. Removing its text changes the verification command and waits for the owner.
  - A connection tab gets no vault secrets. That narrows `terminal-open.md`'s "Environment of a new terminal" for that tab.
  - **Closing a connection types nothing (DT1b).** `portable-pty`'s writer types a newline and end-of-file as it drops (ADR 0045's context). So for a connection PTY, `remove` ends the client by signal (SIGHUP to its process group, up to 1 s, then SIGKILL; on Windows, kill) and reaps it before the writer drops, and those bytes reach no one. A local terminal keeps today's close.
  - A connection opens only from the app's own window: not from `/open`, the phone remote, MCP or an agent.
