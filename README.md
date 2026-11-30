# opencode-hardness

OpenCode plugins, configuration, commands, and install scripts for the `opencode-hardness` setup.

## Overview

This repository contains OpenCode v2 plugins (`@opencode/plugin` Promise API), an install script, **OpenCode slash commands** (installed to `~/.config/opencode/commands/`), and an example `opencode.json` configuration. The plugins enforce trustworthy subagent delegation, dynamic model catalog publishing, persistent memory, knowledge-graph hygiene, tool-level scoping, and automatic post-edit validation.

## Plugins

| Plugin | Description | Documentation |
|--------|-------------|---------------|
| [delegation](plugins/delegation/) | Structured receipts and shape validation for subagent delegation | [README](plugins/delegation/README.md) |
| [freellm](plugins/freellm/) | Discovers FreeLLMAPI models and publishes them into the OpenCode provider catalog | [README](plugins/freellm/README.md) |
| [memory-store](plugins/memory-store/) | SQLite-backed memory and checkpoints with FTS5 search | [README](plugins/memory-store/README.md) |
| [graphify-navigator](plugins/graphify-navigator/) | Graphify knowledge graph availability and freshness checks | [README](plugins/graphify-navigator/README.md) |
| [scope-guard](plugins/scope-guard/) | Tool-level gate: directory/extension per agent, concurrency, loop detection | [README](plugins/scope-guard/README.md) |
| [post-edit-validate](plugins/post-edit-validate/) | Domain gate commands after every write/edit | [README](plugins/post-edit-validate/README.md) |

## OpenCode Slash Commands

After installation, these commands are available in the OpenCode TUI (type `/` to see them):

| Command | Description | Plugin |
|---------|-------------|--------|
| `/gate-metrics` | Show gate metrics summary | post-edit-validate |
| `/gate-metrics-list` | List all gate metric entries | post-edit-validate |
| `/gate-metrics-clear` | Clear all gate metrics | post-edit-validate |
| `/graphify-update` | Update Graphify knowledge graph | graphify-navigator |
| `/memory-list` | List memory facts | memory-store |
| `/memory-search` | Search memory facts | memory-store |
| `/memory-delete` | Delete a memory fact | memory-store |
| `/memory-clear` | Clear namespace | memory-store |
| `/memory-checkpoints` | List session checkpoints | memory-store |
| `/memory-stats` | Show memory statistics | memory-store |
| `/delegation-receipt` | View delegation receipt | delegation |
| `/scope-check` | Check agent scope | scope-guard |

Commands are installed to `~/.config/opencode/commands/` by `./install.sh`.

## Install

**Plugins are auto-discovered** — just place them in `~/.config/opencode/plugins/` and OpenCode loads them automatically at startup. No `plugins` array in `opencode.json` is needed.

Each plugin follows the OpenCode **package plugin** pattern: a directory in `~/.config/opencode/plugins/<name>/` with its own `package.json` declaring `@opencode/plugin` as a dependency. Dependencies are installed once globally in `~/.config/opencode/node_modules/`.

```sh
git clone https://github.com/EmanuProds/opencode-hardness.git
cd opencode-hardness
./install.sh
cd ~/.config/opencode && bun install
```

The installer copies each plugin into `~/.config/opencode/plugins/<name>/` (manifest `package.json`, `main.ts`, `modules/`), removes stale file-plugin entrypoints, and backs up any existing `~/.config/opencode/opencode.json` before overwriting it.

Restart OpenCode after installation so all plugins are discovered automatically.

> **Note**: The `plugins` key in `opencode.json` is only needed for npm packages, explicit local paths with options, or to enable/disable plugins by ID. Local plugins in `~/.config/opencode/plugins/` are loaded automatically without any config.

## Quick Start

### 1. Create a project with gate configuration

```bash
# In your project root
cp /path/to/opencode-hardness/gate.json .
# Edit gate.json for your project
```

The `post-edit-validate` plugin will:
- Auto-detect project root (`.git/`, `package.json`, `go.mod`, etc.)
- Create `gate.json` automatically if missing
- Auto-generate `gateCommands` based on detected language (TypeScript, Go, Rust, Python)

### 2. Enable Graphify Auto-Update

The `graphify-navigator` plugin auto-updates the knowledge graph after each subagent receipt by default. Configure in `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/graphify-navigator",
      "options": {
        "autoUpdate": true,
        "autoUpdateCommand": "/graphify --update"
      }
    }
  ]
}
```

### 3. Run Tests

```bash
# All plugins
bun test plugins/

# Specific plugin
bun test plugins/post-edit-validate/
bun test plugins/delegation/
```

## Plugin Structure

Each plugin directory follows the standard layout:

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

## Documentation

- [Troubleshooting](docs/troubleshooting.md) — Common issues and fixes
- [Gate JSON Configuration](docs/gate-json.md) — Detailed gate.json schema
- [Graphify Auto-Update](docs/graphify-auto-update.md) — Graphify update options
- [Changes](docs/CHANGES.md) — Summary of implemented features

## License

MIT
