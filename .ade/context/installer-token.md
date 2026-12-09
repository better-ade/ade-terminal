# The installer's API token: `ADE_INSTALL_GITHUB_TOKEN`

Built in story CI1 (`_bmad-output/backlog/story-ci1-installer-signs-api-calls.md`).
Tests: `scripts/installerToken.test.ts`.

- `docs/install.sh` signs its api.github.com calls (`/releases/latest`, `/releases/tags/<v>`, and the `latest`
  fallback after a missing tag) only when `ADE_INSTALL_GITHUB_TOKEN` is set and not empty. It never reads
  `GITHUB_TOKEN`: one already in a user's shell may be expired or narrow, and was never meant for the installer.
- The header `Authorization: Bearer <token>` reaches curl on stdin (`-H @-`), never in its argv, so `ps` can't show
  it. Needs curl 7.55 or later.
- The token goes to api.github.com only. Asset downloads and `SHA256SUMS` are never signed: they are public and
  redirect to another host.
- In CI, only the `installer-linux` job in `.github/workflows/ci.yml` sets it, to `${{ github.token }}`, at job level.
  The workflow's permissions stay `contents: read`, so that token can only read.
- Unset, the installer behaves as before CI1: no header, same output.
