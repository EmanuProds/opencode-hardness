# opencode-hardness

OpenCode plugins, configuration, and install scripts for the `opencode-hardness` setup.

## Overview

This repository contains OpenCode v2 plugins (`@opencode/plugin` Promise API), an install script, and an example `opencode.json` configuration. The plugins enforce trustworthy subagent delegation, dynamic model catalog publishing, persistent memory, knowledge-graph hygiene, tool-level scoping, and automatic post-edit validation.

## Plugins

| Plugin | Description |
|--------|-------------|
| [delegation](plugins/delegation/) | Structured receipts and shape validation for subagent delegation |
| [freellm](plugins/freellm/) | Discovers FreeLLMAPI models and publishes them into the OpenCode provider catalog |
| [memory-store](plugins/memory-store/) | SQLite-backed memory and checkpoints with FTS5 search |
| [graphify-navigator](plugins/graphify-navigator/) | Graphify knowledge graph availability and freshness checks |
| [scope-guard](plugins/scope-guard/) | Tool-level gate: directory/extension per agent, concurrency, loop detection |
| [post-edit-validate](plugins/post-edit-validate/) | Domain gate commands after every write/edit |

## Install

Each plugin follows the OpenCode **package plugin** pattern: a directory in `~/.config/opencode/plugins/<name>/` with its own `package.json` declaring `@opencode/plugin` as a dependency. Dependencies are installed once globally in `~/.config/opencode/node_modules/`.

```sh
git clone https://github.com/EmanuProds/opencode-hardness.git
cd opencode-hardness
./install.sh
cd ~/.config/opencode && bun install
```

The installer copies each plugin into `~/.config/opencode/plugins/<name>/` (manifest `package.json`, `main.ts`, `modules/`), removes stale file-plugin entrypoints, and backs up any existing `~/.config/opencode/opencode.json` before overwriting it.

Restart OpenCode after installation so all plugins are discovered automatically.

Other plugins can be added to `opencode.json` manually by referencing their local folder:

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/freellm",
      "options": {
        "providerId": "freellm",
        "baseURL": "http://127.0.0.1:31415"
      }
    }
  ]
}
```

## Testing

```sh
cd plugins/<plugin-name>
bun test
```

## Plugin structure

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

## Development

Work on `develop`. Merge selectively to `main` when ready for release. Tag only when requested.

## License

MIT

## Development

Work on `develop`. Merge selectively to `main` when ready for release. Tag only when requested.

## License

MIT
