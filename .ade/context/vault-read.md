# Contract: who may read a saved secret's value

The vault's index holds names; values are only in the OS keychain.

## Readers
| Reader | What it does with the value |
|---|---|
| `vault::env_for_terminals` (Rust) | environment of terminals ADE opens |
| `vault_copy(name)` | Rust writes it to the clipboard; answers `null` |
| `vault_reveal(name)` | returned to the webview, on a user press |

`vault_get` no longer exists. `vault_reveal` is invoked by
`src/components/SecretRows.tsx` only.

## Rules
- A name must pass `valid_name` and be in the index, else 0 keychain reads.
- Both commands sit inside `gate_ipc`: the Artifact viewer is refused.
- Errors are fixed strings naming only the secret. Never format a keyring or
  clipboard error (`BadEncoding` carries the value).
- The webview holds at most one value, as a text node: never an attribute,
  input, store, storage, log, toast or notice.
- A host-only key (the planned Orgo caller's `ORGO_API_KEY`) goes on
  `vault::HOST_ONLY`: `vault_reveal` refuses it, `vault_copy` still works.
  Replaces the "allowlist first" wording in decision 0010.

## Timings
| What | When |
|---|---|
| Revealed value re-masked | 30 s wall clock, window blur, page hidden, Hide, Replace, Delete, another reveal, tab change, panel close |
| Copied value cleared | 30 s wall clock or a normal quit, only if the clipboard still holds it |

A clipboard that can't be read or cleared, or shows no text, is looked at again
for about a minute, and once more on quit. A write that fails part way is taken
back. Delete and Replace do not clear a value already copied.

## What this is not
Not a barrier against script running in an ADE window: it can call
`vault_list` and `vault_reveal`, or open a terminal. Screenshots, other apps
reading the clipboard within 30 s, and a force quit or crash (value stays on
the clipboard) are not covered.
