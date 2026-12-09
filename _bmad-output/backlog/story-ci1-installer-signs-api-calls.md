---
type: story
title: "CI1: the installer check signs its API calls"
parent: ""
covers: []
after: []
assignee: ""
risk: high
hitl: false
---

# CI1: the installer check signs its API calls

Status: **Approved**. The owner said yes on 2026-12-09, after the Linux installer job failed on PRs #200 and #201
with "could not reach the GitHub release API" and then passed on a rerun.

Risk: **high**. It handles a token. Review: the build's thorough review plus one adversarial pass on the stronger
model, with at most one fix round. Verification: the command in `docs/architecture.md`, unchanged.

## Why

`docs/install.sh` asks api.github.com which release to install, with no token. A GitHub runner shares its address
with other jobs, and GitHub allows 60 unsigned API calls an hour per address. When the limit is hit, `curl -f` fails,
the script says it "could not reach the GitHub release API", and the job goes red on a change that has nothing to do
with installing. A signed call has a limit of its own.

## Defaults the coordinator applied

- *(default)* The script reads a variable of its own, `ADE_INSTALL_GITHUB_TOKEN`, not `GITHUB_TOKEN`. Users pipe this
  script from the website. A `GITHUB_TOKEN` already in someone's shell can be expired or narrow. Sending it would turn
  a working install into a 401, and would send a token they never meant to give the installer. Only CI sets the new
  variable.
- *(default)* The header reaches curl on stdin (`-H @-`), never in its argv, so another user on the machine can't read
  the token in `ps`. Header files need curl 7.55 or later (2017), which Ubuntu 18.04 already has.
- *(default)* The token goes only to api.github.com. Asset downloads and SHA256SUMS stay unsigned. They are public, and
  they redirect to another host.

## Change

`docs/install.sh:88` and `:93`, today:
```sh
if ! META="$(curl -fsSL "$META_URL" 2>/dev/null)"; then
```
```sh
  if curl -fsSL "$API/latest" >/dev/null 2>&1; then
```
Proposed:
```diff
+# GitHub's API, signed when ADE_INSTALL_GITHUB_TOKEN is set (CI does), so a shared
+# runner's address isn't refused for rate. The header goes on stdin, never in argv.
+api() {
+  if [ -n "${ADE_INSTALL_GITHUB_TOKEN:-}" ]; then
+    printf 'Authorization: Bearer %s\n' "$ADE_INSTALL_GITHUB_TOKEN" | curl -fsSL -H @- "$1"
+  else
+    curl -fsSL "$1"
+  fi
+}
+
-if ! META="$(curl -fsSL "$META_URL" 2>/dev/null)"; then
+if ! META="$(api "$META_URL" 2>/dev/null)"; then
```
```diff
-  if curl -fsSL "$API/latest" >/dev/null 2>&1; then
+  if api "$API/latest" >/dev/null 2>&1; then
```

`.github/workflows/ci.yml:224-227`, today:
```yaml
  installer-linux:
    name: Linux installer (shellcheck, real install)
    runs-on: ubuntu-latest
    steps:
```
Proposed:
```diff
   installer-linux:
     name: Linux installer (shellcheck, real install)
     runs-on: ubuntu-latest
+    env:
+      # Signs install.sh's GitHub API calls; unsigned, a shared runner hits the rate limit (CI1).
+      ADE_INSTALL_GITHUB_TOKEN: ${{ github.token }}
     steps:
```
The workflow's `permissions: contents: read` (ci.yml:13-14) stays as it is. That token can only read this public repo.

## Acceptance criteria

Tests go in `scripts/installerToken.test.ts`. Its fake `curl` follows `scripts/linuxArm64.test.ts` and also records
each call's argv and stdin to a file.

1. **ci1_token_signs_api_calls**: with `ADE_INSTALL_GITHUB_TOKEN` set, every api.github.com call (`latest`, a
   `tags/<v>` with `--version`, and the `latest` fallback after a missing tag) gets `Authorization: Bearer <token>` on
   stdin, and no argv holds the token.
2. **ci1_token_stays_with_the_api**: with the variable set, the asset download and the SHA256SUMS call get no header
   and no token on stdin, and the token appears nowhere in stdout or stderr, including from `--dry-run` and from a
   failed run.
3. **ci1_no_token_no_header**: with the variable unset (and a `GITHUB_TOKEN` set), no call has `-H` or reads stdin,
   and the output matches today's. The CT15 tests in `scripts/linuxArm64.test.ts` stay green.
4. **ci1_ci_job_passes_the_token**: `ci.yml`'s `installer-linux` job sets `ADE_INSTALL_GITHUB_TOKEN` to
   `${{ github.token }}`, no other job sets it, and the top-level permissions are still only `contents: read`.
5. `shellcheck --severity=warning docs/install.sh` is clean, and the verification command passes. Evidence: the
   Linux installer job on the PR is green.

## Not in this story

- Retries or a longer timeout in install.sh.
- The Windows installer, which does not call the API in CI.
- Any change to who can download a release.
