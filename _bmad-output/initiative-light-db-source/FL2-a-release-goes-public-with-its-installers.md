# FL2: a release goes public with its installers

Status: **Approved** (owner, 2026-12-09: "yes all", to "Build FL2? It keeps each new release a draft until all
its installers are up"). Risk: **high**: it changes how a release is published and what the public installer
sees (production). Review: the build's thorough review plus one adversarial pass, on the stronger model, with at most
one fix round. Verification: the command in `docs/architecture.md`, "In force", unchanged.

## Why
A release is public before its installers exist. `create-release` publishes it at once (`draft: false`). The four
builds then take about 30 minutes to upload, and SHA256SUMS comes last. During that time, `releases/latest` is the
empty release, and `docs/install.sh` stops:
```
ADE installer
  platform: Linux (AppImage)
  version:  v0.35.0
  this release has no amd64.AppImage asset
```
That is run 48131791008 on PR #195, 2026-12-08 18:34 UTC, while the v0.35.0 run 48131578016 was still building. Any
user who ran the one-line install then saw the same error. The CI step "Help and dry run" reads the real latest
release, so every PR whose CI overlaps a release fails it. That is the "installer --dry-run flake".

A failed required build leaves a public release with some installers and no SHA256SUMS, and `install.sh` cannot verify
those installers.

`.github/workflows/release.yml:78-81`
```yaml
          # Appends "What's Changed" and a Full Changelog link to the previous tag.
          generate_release_notes: true
          draft: false
          prerelease: false
```
`.github/workflows/release.yml:265-271`
```yaml
  # Publishes SHA256SUMS over the installers, so install.sh can verify what it
  # downloaded instead of trusting HTTPS alone. Runs after every build job, as
  # the sums must cover the whole set.
  checksums:
    name: Publish SHA256SUMS
    needs: build
    runs-on: ubuntu-latest
```
`release.yml` ends at line 299, after the SHA256SUMS upload.

## Defaults the coordinator applied
- *(default)* The release stays a draft until SHA256SUMS is up. A new last job, `publish`, makes it public and the
  latest release. `releases/latest` and `releases/tags/<tag>` never return a draft, so `install.sh` and the CI step see
  the previous complete release until then. `install.sh` does not change.
- *(default)* If a required build or the checksums fail, `publish` is skipped and the release stays a draft. To finish
  it, re-run the failed jobs (`gh run rerun <id> --failed`); `publish` then runs. Re-running the whole workflow is not
  supported: `create-release` would make a second draft.
- *(default)* The optional Linux arm64 build still can't hold the release back: `continue-on-error` keeps `build`
  successful, as today.
- *(default)* A draft has no tag until it is published. On a manual run, the tag is then made at `target_commitish`,
  the commit that was built. That is already set, and the build jobs check out `github.sha`, never the tag.

## Change

### 1. The release starts as a draft
```diff
           # Appends "What's Changed" and a Full Changelog link to the previous tag.
           generate_release_notes: true
-          draft: false
+          # Story FL2: a draft until every installer and SHA256SUMS is up. The
+          # `publish` job makes it public; /releases/latest never returns a draft.
+          draft: true
           prerelease: false
```
The uploads stay as they are. `gh release upload` and `gh release download` find a draft by its tag name.

### 2. A last job publishes it
```diff
           gh release upload "$RELEASE_TAG" SHA256SUMS --clobber \
             --repo "$GITHUB_REPOSITORY"
+
+  # Story FL2: public only once SHA256SUMS covers the installers. Skipped, so
+  # the release stays a draft, when a required build or the checksums failed.
+  publish:
+    name: Publish the release
+    needs: checksums
+    runs-on: ubuntu-latest
+    steps:
+      - name: Make the draft the latest release
+        env:
+          GH_TOKEN: ${{ github.token }}
+        run: gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false --latest
```

### 3. The tests
A new static test `scripts/releaseDraft.test.ts` reads `release.yml`, in the shape of `scripts/linuxArm64.test.ts`.

## Acceptance criteria
1. **fl2_release_starts_as_draft**: the "Create GitHub Release" step has `draft: true`, and no step in `release.yml`
   other than `publish` sets `draft: false` or `--draft=false`.
2. **fl2_publish_after_checksums**: the `publish` job's `needs` is `checksums`. Its one command is
   `gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false --latest`, with `GH_TOKEN` from
   `github.token`.
3. **fl2_publish_skipped_on_failure**: neither `publish` nor `checksums` has an `if:` (no `always()`, no
   `!cancelled()`), so a failed required build leaves a draft.
4. **fl2_uploads_by_tag**: every `gh release upload` and `gh release download` in `release.yml` names
   `"$RELEASE_TAG"`, never a release id or `latest`.
5. The CT15 tests in `scripts/linuxArm64.test.ts` and `scripts/appimageIcon.test.ts` stay green, and the verification
   command passes.

## Checked at the next release
These are not ACs, because nothing can run a release before the merge. The coordinator watches the first release run
after FL2 merges and records in the journal:
- while the builds run, `gh release view <tag> --json isDraft` gives `true`, and `releases/latest` is still the previous
  version;
- after `publish`, the release is public, it is the latest, and it has 7 assets including SHA256SUMS.

If the first run does not publish, the release stays a draft and nothing public changes. The fix is
`gh release edit <tag> --draft=false --latest` by hand, plus a fix round on this story.

## Not in this story
- Changes to `docs/install.sh`.
- Changes to the "Help and dry run" CI step. It passes once `latest` is always complete.
- The Homebrew cask and the ADE Computer's pinned version. Both read a published release by tag, which works as
  before.
