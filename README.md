<p align="center">
  <img src="ade_logo.png" alt="ADE - Agentic Development Environment" width="120" style="border-radius: 20px;">
</p>

<h1 align="center">ADE: Agentic Development Environment</h1>

<p align="center"><strong>The terminal for building products with AI.</strong></p>

<p align="center">
  <a href="https://github.com/better-ade/ade-terminal/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/better-ade/ade-terminal/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/better-ade/ade-terminal/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/better-ade/ade-terminal?label=release&color=7C8FFF"></a>
  <a href="https://github.com/better-ade/ade-terminal/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/better-ade/ade-terminal/total?color=4CC38A"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-5A616D">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-4CC38A"></a>
  <a href="https://github.com/better-ade/ade-method/releases/latest"><img alt="ade-method" src="https://img.shields.io/github/v/release/better-ade/ade-method?label=ade-method&color=BC8CFF"></a>
</p>

<p align="center">
  <a href="https://ade.ardata.tech/"><strong>Website</strong></a> ·
  <a href="https://github.com/better-ade/ade-terminal"><strong>Source</strong></a> ·
  <a href="https://ade.ardata.tech/guide/"><strong>User guide</strong></a> ·
  <a href="https://github.com/better-ade/ade-terminal/releases/latest"><strong>Download</strong></a>
</p>

ADE is a fast desktop terminal for macOS and Linux, built around **Claude Code**, with Codex and local models running alongside it: tabs, split panes, an editor, a browser and live views that show what each agent is doing and what it costs. It is a standalone terminal. **ade brings the method**: open your hub in any terminal, this one included, and the same rules, roles and verification gate apply. The app writes no method files into a project you open.

## AI Agents

- **Many agents at once**: run Claude Code, Codex or any CLI agent in parallel tabs and split panes. The fleet view tracks every agent and sub-agent on a live timeline with its real cost.
- **Prompt scratchpad**: draft long prompts under every terminal with prompt tips and de-slop, send with one key, chain steps and reuse from history. Drafts survive crashes.
- **Tokens & cost**: spend at API prices, cache savings and context meters, plus one-click token savers (compact paste, context guard, context diet).
- **Anti-slop**: the ADE plugin for Claude Code (anti-slop skill, a slop check before Claude finishes and `/ade:deslop`), plus a slop check on your uncommitted changes.
- **MCP library & Secrets vault**: 16 curated MCP servers added to `.mcp.json` in one click, with `${NAME}` references to secrets kept in your OS keychain and never synced.

## Blockchain Engineering Tooling

- **Contracts panel**: one key opens build, test, gas report, coverage, Slither and Aderyn analysis and a local chain for Foundry, Hardhat and Anchor projects.
- **Workbench**: run Foundry tests one at a time with gas, fuzz runs and counterexamples, then deploy and call contracts on Anvil with decoded events and reverts.
- **Reviewed deploys**: real-network deploy commands are typed into the terminal for you to review, never run automatically. ADE never handles, stores or syncs private keys.
- **ABI viewer**: functions, events and errors with their selectors, and Anchor IDLs with their accounts.

## Also in ADE

- **Clickable files, live preview and an editor**: any file clicked in the terminal opens beside it: Markdown with Mermaid, PDF, Word, images, HTML, and source code read-only in Monaco. *Open in tab* opens code in a Monaco editor tab that saves back to disk, with a live diagram pane for `.mmd` files.
- **Code trail**: a panel docked beside each terminal tab with the folder's repositories and their changed files, each file shown whole with its changes against `HEAD` marked; its Task trail lists the code changes per task, from the repositories' commits.
- **Voice dictation**: talk into the scratchpad instead of typing a long prompt.
- **Auto-save and sync**: sessions restore after a crash; settings, notes and Claude memory sync through your own private git repo.
- **Precision**, the default theme, with eight more presets (GitHub Dark, Dracula, Monokai Pro, Nord, Catppuccin Mocha, Solarized Dark, Tokyo Night, One Dark), per-colour overrides and a terminal palette that stays legible against the UI. The saved theme paints before the first frame, so a cold start never flashes.

## Install

```bash
curl -fsSL https://ade.ardata.tech/install.sh | bash
```

Works on macOS (Apple Silicon and Intel) and Linux x86_64 and arm64. It picks the right
build, checks it against the release's `SHA256SUMS`, and installs without sudo.
Pass `--dry-run` to see what it would do, or `--help` for the options.

**Installers**: download from the [latest release](https://github.com/better-ade/ade-terminal/releases/latest): `.dmg` for macOS (Apple Silicon and Intel) and `.deb` or `.AppImage` for Linux.

ADE works with [Claude Code](https://docs.anthropic.com/en/docs/claude-code), Codex and Ollama. See the [user guide](https://ade.ardata.tech/guide/) to get started.

## Where it fits

ADE is the desktop terminal. Around it: [ade](https://github.com/better-ade/ade-cli), the command for any terminal;
[ade-brain](https://github.com/better-ade/ade-brain), the hub; [ade-method](https://github.com/better-ade/ade-method),
the method (rules and roles); [ade-skills](https://github.com/better-ade/ade-skills), the skills;
[ade-secrets](https://github.com/better-ade/ade-secrets), the keys; and
[ade-computer](https://github.com/better-ade/ade-computer), an isolated desktop to run it all in. The website is
[ade.ardata.tech](https://ade.ardata.tech/).

## Licence

ADE is free and open source under the [MIT licence](LICENSE). Every feature, no account, no keys, no telemetry. Use it at work, fork it, ship your own build, no permission needed.

Issues and pull requests are welcome, on the app. Role and method issues belong on [ade-method](https://github.com/better-ade/ade-method). [CONTRIBUTING.md](CONTRIBUTING.md) has the build steps and what CI checks.

## Used on real work

ADE is the tool behind [ardata.tech](https://ardata.tech)'s projects. The agent fleet and the contract tooling exist because client work needed them, not as a demo. It is also the tool used in [ardata academy](https://ardata.academy)'s AI training, the same setup in every lesson.

More on the [website](https://ade.ardata.tech/#built-with).

## Support

For help, licensing and team purchases, get in touch via the [website](https://ade.ardata.tech/). The [troubleshooting guide](https://ade.ardata.tech/guide/troubleshooting/) covers common issues.

© 2025–2026 Alvin Reyes · [MIT](LICENSE)
