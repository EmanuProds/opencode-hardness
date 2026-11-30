# opencode-hardness — AGENTS.md

This repository holds OpenCode plugins, configuration, and install scripts for the `opencode-hardness` setup.

## Repository structure

```
plugins/
  delegation/          — Delegation protocol: structured receipts and shape validation
  memory-store/        — Persistent memory and session checkpoints (SQLite + FTS5)
  graphify-navigator/  — Graphify knowledge graph hygiene checks
  scope-guard/         — Tool-level gate: scope per agent, concurrency, loop detection
  post-edit-validate/  — Domain gate commands after every write/edit
commands/              — OpenCode slash commands (installed to ~/.config/opencode/commands/)
install.sh             — Shell installer: copies plugins + commands, backs up opencode.json
opencode.json          — OpenCode configuration (template with model/provider/permissions)
```

## Global AGENTS.md

**This repo follows the global AGENTS.md at `~/.config/opencode/AGENTS.md`.**  
It defines mandatory conventions for:

- **Language**: pt-BR conversation, English code/docs, English commits (title only)
- **Security**: No secrets, no sudo, approval for destructive commands
- **Research**: Internet-first validation, no shell for discovery
- **Persistent Memory**: SQLite + FTS5 ritual (recall → work → store → verify)
- **Graphify-First**: Every symbol/search starts with `graphify query/path/explain`

## Plugins

| Plugin | Purpose |
|--------|---------|
| `delegation` | Receipt protocol for subagent delegation; enforces artifact shape and gate output before trust |
| `memory-store` | Durable facts and session checkpoints in SQLite with FTS5 search and optional Jev reranking |
| `graphify-navigator` | Warns if `graphify-out/graph.json` is missing or stale before/after delegation |
| `scope-guard` | Directory/extension scope per agent, concurrency limit (5 subagents), loop detection, known-tool allowlist |
| `post-edit-validate` | Runs domain gate commands (build/lint/vet) automatically after every write/edit |

## Conventions (Repo-Specific)

- **Code** (variables, functions, classes, types, files, configs): English
- **Code comments**: English — explain _why_, not _what_
- **Internal technical docs** (this file, ADRs, dev READMEs): English
- **Commits**: English, title only, single line, no body, with user confirmation
- **PRs / issues**: English, conventional

## No versions

This repository intentionally does not use version numbers in code, `package.json`, commit messages, or tags. Versions are managed externally via git tags only when requested.

## Development flow

1. Work on the `develop` branch.
2. When a change is ready for release, merge selectively from `develop` to `main`.
3. Tag the release commit on `main` only when requested.

## Security

- Never commit secrets, tokens, or API keys.
- **Never include user data directories, secret paths, or references to sensitive data in code or documentation.**
- The API keys lives in `~/.config/opencode/secrets/*.key` and is referenced via `{file:...}` in `opencode.json`, never written in plain text.
