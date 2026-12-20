# opencode-hardness

This repository holds OpenCode plugins, configuration, and install scripts for the `opencode-hardness` setup.

## Global AGENTS.md

- **Language**: pt-BR conversation/docs/code comments/commits (title only), English code.
- **Security**: No secrets, no sudo, approval for destructive commands.
- **Research**: Internet-first validation, no shell for discovery.
- **Persistent Memory**: SQLite + FTS5 ritual (recall → work → store → verify).
- **Graphify-First**: Every symbol/search starts with `graphify query/path/explain`.

## Persistent memory — mandatory at handoff

At the end of **every** prompt, task, or plan, save the important facts to memory
before handing the result back:

- Use `memory_store` for durable conclusions — decisions, constraints, verified
  causes and fixes, user preferences, blockers. Store the conclusion, not file
  paths or terminal output; use a stable `domain:subject:detail` key.
- Use `memory_checkpoint_save` when work will continue later: objective, current
  state, changed files, and an explicit next step. Checkpoints are session state,
  not knowledge.
- Verify with `memory_recall` / `memory_checkpoint_list` after saving.
- Never store secrets, tokens, or user data. `memory_forget` requires explicit approval.

## Plugins

| Plugin | Purpose |
|--------|---------|
| `delegation` | Receipt protocol for subagent delegation; enforces artifact shape and gate output before trust |
| `memory-store` | Durable facts and session checkpoints in SQLite with FTS5 search and optional Jev reranking |
| `graphify-navigator` | Warns if `graphify-out/graph.json` is missing or stale before/after delegation |
| `scope-guard` | Directory/extension scope per agent, concurrency limit (5 subagents), loop detection, known-tool allowlist |
| `post-edit-validate` | Runs domain gate commands (build/lint/vet) automatically after every write/edit |

## Conventions

- **Conversation** Always simple — Explaining technical terms and English vocabulary in pt-BR, and providing straightforward examples that are easy for anyone to understand.
- **Code** (variables, functions, classes, types, files, configs): English
- **Code comments**: pt-BR — explain _why_, not _what_
- **Internal technical docs** (this file, ADRs, dev READMEs): pt-BR
- **Commits**: pt-BR, title only, single line, no body, with user confirmation (Example: `fix(web): mudança estrutural de rotas`)
- **PRs / issues**: English, conventional

## No versions

This repository intentionally does not use version numbers in code, `package.json`, commit messages, or tags. Versions are managed externally via git tags only when requested.

## Development flow

1. Work on the `develop` branch.
2. Branches of the task are always created and used before modifying the code. Example: task type (feature, fix, refactor, chore)/brief title of the task (motor-folha-contabil) - `feature/calendario-igreja` pt-BR.
3. When a change is ready for release, merge selectively from `develop` to `main`.
4. Tag the release commit on `main` only when requested.

## Security

- Never commit secrets, tokens, or API keys.
- **Never include user data directories, secret paths, or references to sensitive data in code or documentation.**
- The API keys lives in `~/.config/opencode/secrets/*.key` and is referenced via `{file:...}` in `opencode.json`, never written in plain text.
