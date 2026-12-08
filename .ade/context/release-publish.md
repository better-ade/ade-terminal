# A release is a draft until `publish`: `.github/workflows/release.yml`

Built in story FL2 (`_bmad-output/initiative-light-db-source/FL2-a-release-goes-public-with-its-installers.md`).
Tests: `scripts/releaseDraft.test.ts`.

- `create-release` makes the release with `draft: true`. Jobs: `create-release` -> `build` (matrix) -> `checksums`
  -> `publish`. Only `publish` makes it public: `gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY"
  --draft=false --latest`, with `GH_TOKEN` from `github.token`. No other job sets `draft: false` or `--draft=false`.
- `checksums` and `publish` have no `if:` and no `continue-on-error`. A failed required build or a failed checksums
  step skips `publish`, and the release stays a draft. The optional Linux arm64 row can't hold it back
  (`continue-on-error: ${{ matrix.optional == true }}`).
- Inside `release.yml`, every `gh release upload` and `gh release download` names `"$RELEASE_TAG"`, never a release id
  or `latest`: a draft is found by its tag name, and `latest` is the previous published release.
- Outside it, `/releases/latest` and `/releases/tags/<tag>` never return a draft. `docs/install.sh`, `docs/install.ps1`,
  CI's installer dry runs and `scripts/update-homebrew-cask.sh` see a release only once it has every installer and
  `SHA256SUMS`.
- A draft has no git tag until it is published; on a manual run the tag is then made at `target_commitish`
  (`github.sha`).
- To finish a release that stayed a draft: re-run the failed jobs (`gh run rerun <id> --failed`); `publish` then runs.
  Re-running the whole workflow makes a second draft. By hand: `gh release edit <tag> --draft=false --latest`.
- A new job that adds assets goes before `checksums` in the `needs` chain, so `SHA256SUMS` covers it and `publish`
  waits for it.
