# opencode-hardness

Universal OpenCode hardening: global rules, primary agents, plugins, and slash
commands that keep the agent honest — no orchestration, no delegation, no
hallucination.

Works for **any user, any project, any provider**: no user-specific references
in the global rules; models and MCP servers are wired via
`opencode.json.example` placeholders (`{env:...}`/`{file:...}`).

## What it enforces

| Concern | Mechanism |
|---|---|
| Anti-hallucination | **Verify-first** rules in `AGENTS.md` + Context7 as recommended MCP |
| Context economy & continuity | **Memory/graphify ritual** at the start and end of every task (`memory-store` + `graphify-navigator`) |
| No orchestration | `subagent` action **denied globally** in `opencode.json` and in every agent frontmatter |
| Scope safety | `scope-guard` blocks out-of-scope writes and secret access at the host level |
| Verified edits | `post-edit-validate` runs build/lint/typecheck gates after every write/edit (stack auto-detected: Go, TS, Rust, Python) |

## Agents (all primary, least-privilege, no hardcoded model)

| Agent | Edit | Shell | Purpose |
|---|---|---|---|
| `build` | ✅ | ✅ | Executes ready plans, runs gates |
| `plan` | `.tmp/plans/*` only | ❌ | Research + actionable plan, handed to the user |
| `architect` | `.tmp/plans/*` only | ❌ | Design decisions, ADRs, trade-offs |
| `code` | ✅ | ✅ | Fast implementation following existing patterns |
| `contracts` | ✅ | ✅ | API contracts (schema-first), compatibility classification |
| `database` | ✅ | ✅ | Schema/migrations; destructive ops need approval |
| `docs` | ✅ | ✅ | Documentation derived from verified code |
| `review` | ❌ | verify only | Evidence-based review (file + line + why) |
| `troubleshooter` | ❌ | diagnostics | Reproduce → isolate → root cause |
| `ui-builder` | ✅ | ✅ | UI on the project's design system, a11y included |

All inherit the session model (no `model` field) — map agents to models in
your own config if you want per-agent routing.

## Plugins

Default install:

| Plugin | Description | Documentation |
|--------|-------------|---------------|
| [memory-store](plugins/memory-store/) | SQLite-backed memory and checkpoints with FTS5 search | [README](plugins/memory-store/README.md) |
| [graphify-navigator](plugins/graphify-navigator/) | Graphify knowledge graph availability and freshness checks | [README](plugins/graphify-navigator/README.md) |
| [scope-guard](plugins/scope-guard/) | Tool-level gate: directory/extension per agent, concurrency, loop detection | [README](plugins/scope-guard/README.md) |
| [post-edit-validate](plugins/post-edit-validate/) | Domain gate commands after every write/edit | [README](plugins/post-edit-validate/README.md) |

Optional (kept in the repo, **not** installed by default):

| Plugin | Description | Documentation |
|--------|-------------|---------------|
| [delegation](plugins/delegation/) | Structured receipts and shape validation for subagent delegation — enable only if you opt back into orchestration | [README](plugins/delegation/README.md) |

## Slash Commands

Installed to `~/.config/opencode/commands/`:

| Command | Description | Plugin |
|---------|-------------|--------|
| `/graphify-update` | Update Graphify knowledge graph | graphify-navigator |
| `/memory-list` | List memory facts | memory-store |
| `/memory-search` | Search memory facts | memory-store |
| `/memory-delete` | Delete a memory fact | memory-store |
| `/memory-clear` | Clear namespace | memory-store |
| `/memory-checkpoints` | List session checkpoints | memory-store |
| `/memory-stats` | Show memory statistics | memory-store |
| `/scope-check` | Check agent scope | scope-guard |

## Install

Plugins are **auto-discovered** from `~/.config/opencode/plugins/`. The
installer copies each default plugin, installs commands and agents, backs up
your existing `opencode.json`/`AGENTS.md` before overwriting, and cleans up
obsolete files from older installs (including `delegation` and `orchestrate`).

```sh
git clone https://github.com/EmanuProds/opencode-hardness.git
cd opencode-hardness
./install.sh
cd ~/.config/opencode && bun install
```

Then edit `~/.config/opencode/opencode.json` using
`opencode.json.example` as reference: add your provider, models, and MCP
servers (Context7 recommended). Restart OpenCode.

> The `plugins` key in `opencode.json` is only needed for npm packages,
> explicit local paths with options, or enabling/disabling plugins by ID.

## Formatters, LSP and snapshots

- **Formatters** are disabled by default in OpenCode. This repo enables them by
  default in `opencode.json` (`"formatter": true`); built-ins (gofmt, prettier,
  ruff, rustfmt, shfmt, …) run only when their executable and project
  requirements are present. Override or add custom formatters per project via the
  `formatter` object (see https://opencode.ai/docs/formatters/).
- **LSP** is also disabled by default. The example uses `"lsp": true`, which
  enables every built-in LSP whose binary is installed (gopls, vtsls,
  rust-analyzer, pyright, …). Install the binaries you need (or set
  `OPENCODE_DISABLE_LSP_DOWNLOAD=true` to skip auto-downloads). Per-server
  overrides (`disabled`, `command`, `extensions`, `env`, `initialization`) go
  under `lsp.<name>`.
- **Snapshots** are enabled (`"snapshots": true`) so file edits can be reverted.
- **Compaction** is enabled by default (`compaction.auto` + `background`) to
  keep long sessions within the model's context window; tune `keep.tokens` if
  exact recent details matter.
- **External directories** are denied by default (`external_directory: deny`)
  for hardening; allow specific paths via permission rules when needed.
- Each agent declares a `name` (stable ID, independent of file path) and a
  `steps` cap to avoid runaway loops.
- OpenCode also reads nested `AGENTS.md` (nearest-first) and files listed in
  `instructions` (globs/URLs). Put repo-wide guidance at the project root and
  narrower guidance closer to the code. See https://opencode.ai/docs/instructions/.

## Tests

```bash
bun test plugins/          # all default plugins
bun test plugins/delegation/  # optional plugin, still tested in repo
```

## Plugin Structure

```
plugins/<name>/
├── main.ts              — Plugin.define entrypoint
├── package.json         — manifest (name, exports, dependencies)
├── modules/
│   ├── core.ts          — types, constants, pure helpers
│   └── handlers.ts      — execution logic (tool handlers)
├── lib/                 — optional shared libraries
├── main.test.ts         — unit tests
└── README.md            — plugin-specific docs
```

## License

MIT
