---
type: story
title: "TH2: an AI drafts the prompt in the Thoughts pad"
parent: ""
covers: []
after: [TH1]
assignee: ""
specialist: backend
risk: high
hitl: true
---

# TH2: an AI drafts the prompt in the Thoughts pad

Status: **Draft. Needs the owner's approval before build** (rules.md section 3: it sends typed text, which may hold
secrets, to a model; high risk). Owner, 2026-12-10: "have an AI to help drafting prompt". Risk: **high**. Review: the
build's thorough review plus one adversarial pass on the stronger model; at most one fix round. Verification: the
command in `docs/architecture.md`.

Defaults the coordinator applied (the owner can change them):
- The model is called through the local `claude` CLI on the person's own login: `claude -p`, non-interactive, no
  tools, no session saved, the smaller model `claude-haiku-5-5` unless a setting names another. Never an API key the app
  stores.
- The reply replaces the pad's text only when the person accepts it; Undo brings the original back.
- Nothing is sent when the text looks like a secret. The pad says why and sends nothing.

## Today
The pad ("Thoughts", `src/components/Scratchpad.tsx`) has no model help. It routinely holds secrets (a pasted bot
token, a password). **No content-level secret detector exists in the app**: `cli_guard/creds.rs` judges credential
file paths in commands, not text; the vault and `ConnectDialog` keep passwords by name. So this story adds one detector
(not copies of it), in the one place the build picks, and records it in the context store for reuse.

## Change
1. A **Draft** button on the pad (docked or popped out, TH1) sends the pad's text to `claude -p` and shows the reply
   as a proposal beside the original: **Accept** replaces the text; **Dismiss** keeps it; **Undo** after Accept
   restores the original.
2. **Before any send**, the secret check runs on the whole text. A match blocks the send and the pad says which kind
   ("looks like a token", "a password line", "a private key", "a long random string") without showing the match.
   Checks: known token shapes (for example `ghp_`, `xox`, `sk-` prefixes, a bot token `digits:letters`), a
   `password:`, `secret:` or `token:` style line with a value, a `-----BEGIN ... PRIVATE KEY-----` block, and a long
   high-entropy string. The check errs toward blocking. There is no "send anyway".
3. Not sent while offline, or when `claude` is not found or not signed in: the pad says so and nothing runs.
4. A time limit (30 s); on expiry the process is killed and the pad says it timed out.
5. The request and the reply are never written to History, Notes, a log, a crash report or the session file. The
   proposal lives in memory until accepted or dismissed.
6. The CLI is run with no tools, no MCP and no project settings, so the reply is text only. The text goes on stdin,
   never on the command line (`ps` shows arguments).

## Acceptance criteria (each named by its test)
1. `th2_secret_blocks_send` (`src/lib/__tests__/secretShape.test.ts`): each shape in change 2 (token prefixes, a bot
   token, a `password:` line, a private key block, a long high-entropy string) is flagged; plain prose and a normal
   code sample are not.
2. `th2_blocked_says_why_not_what` (`src/components/__tests__/ScratchpadDraft.test.tsx`): a blocked text shows the
   kind, never the matched text, and `claude` is not started.
3. `th2_accept_undo`: Accept replaces the text with the reply; Undo restores the original exactly; Dismiss changes
   nothing.
4. `th2_text_on_stdin` (`src-tauri/src/draft.rs` test module): the spawned command's arguments never contain the
   text; the text is on stdin; the arguments carry no tools and the model name from settings, else `claude-haiku-5-5`.
5. `th2_no_api_key`: the command's environment carries no API key the app stores; it uses the person's login only.
6. `th2_offline_or_missing_cli`: with no network or no `claude`, the pad says so and no process is spawned.
7. `th2_timeout_kills`: a run past the limit is killed and reported; no partial reply is shown.
8. `th2_nothing_persisted`: after a draft, History, Notes, localStorage, the session file and the app log hold neither
   the request nor the reply.
9. `th2_one_draft_at_a_time`: Draft is disabled while one runs; closing the pad cancels it.

## Context store
Update `.ade/context/thoughts-pad.md` (from TH1): the Draft command's contract (its name, arguments, the CLI flags,
the limit, what is never stored), and where the secret check lives so other features can reuse it.

## Not in this story
- A stored API key or any provider other than `claude` (the gateway work is separate).
- Drafting from History or Notes, or auto-draft while typing.
- Sending the reply to a terminal on its own: the person still presses Send.
