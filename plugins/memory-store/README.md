# @opencode-hardness/memory-store

Persistent memory and session checkpoints for OpenCode, backed by SQLite with FTS5 full-text search and optional Jev (System One) reranking.

## Install

The plugin is auto-discovered via its entrypoint in `~/.config/opencode/plugins/memory-store.ts`. No `plugins` section in `opencode.json` is required (adding one risks double-loading).

## Module layout

- `main.ts` — plugin real (`Plugin.define`) plus pure helper `buildMatchQuery` re-exported.
- `main.test.ts` — unit tests for `buildMatchQuery` (imports from `./main.ts`).
- `../plugins.test.ts` — integration tests for store/recall/forget/checkpoint/TTL (repo-level).
- `modules/core.ts` — types, constants, helpers puros (`NAMESPACE`, `DB_PATH`, `FTS_SHAPE`, `MEMORY_DB_DIR`, `PluginOptions`, `resolveOptions`, `buildMatchQuery`, `hashValue`, `rowToFact`, `MemoryRow`, `CheckpointRow`).
- `modules/handlers.ts` — lógica de execução (`MemoryHandlers`: store, recall, forget, checkpoint_save, checkpoint_list, checkpoint_restore).
- `lib/jev-client.ts` — Jev (System One) reranker opcional, fail-closed (carregado apenas quando `MEMORY_RERANK_JEV=1`).

## Tools

| Tool | Description |
|---|---|
| `memory.store` | Store a durable fact with key, value, namespace, tags, confidence. Refuses to overwrite divergent values unless `overwrite=true`. Supports `ttlSeconds` for expiry. |
| `memory.recall` | Retrieve facts by free-text query (FTS5), namespace, or both. Expired facts (ttlSeconds) are excluded. Optional Jev reranking via `MEMORY_RERANK_JEV=1`. |
| `memory.forget` | Delete a stored fact by key and namespace. |
| `memory.checkpoint_save` | Persist a session checkpoint (name, summary, payload). |
| `memory.checkpoint_list` | List checkpoints, newest first. |
| `memory.checkpoint_restore` | Retrieve full checkpoint payload by name. Returns parsed JSON payload when possible. |

## Features

- **SQLite + FTS5**: Full-text search across keys and values with proper MATCH syntax.
- **Conflict handling**: `store` detects divergent values and requires explicit `overwrite=true`.
- **Content hashing**: SHA-256 of values detects actual changes vs idempotent writes.
- **TTL expiration**: `ttlSeconds` marks facts for automatic exclusion from `recall` after expiry.
- **Checkpoints**: Session state persisted as JSON with working directory tracking.
- **Jev reranking** (opt-in): Set `MEMORY_RERANK_JEV=1` and provide `OPENCODE_ZEN_API_KEY` to rerank recall results with TypeSafe's System One model. Safe: only reorders, never truncates; degrades to FTS5 on failure.

## Database

Location: `~/.config/opencode/memory/memory.db`

Tables:
- `memories` — facts with key, value, namespace, tags, confidence, source, timestamps, expires_at
- `memories_fts` — FTS5 virtual table for full-text search
- `checkpoints` — session checkpoints
- `memory_conflicts` — audit log of overwritten values
- `memory_meta` — schema version tracking (FTS shape + SQLite version)

## Plugin options

| Option | Type | Default | Description |
|---|---|---|---|
| `dbPath` | string | `~/.config/opencode/memory/memory.db` | Caminho alternativo para o banco SQLite |
| `ftsEnabled` | boolean | `true` (se FTS5 disponível) | Ativa/desativa índice FTS5 |
| `ttlSeconds` | number | — | TTL global padrão para fatos (segundos) |

## Reranker (optional)

```bash
export MEMORY_RERANK_JEV=1
export OPENCODE_ZEN_API_KEY=your_key
```

## OpenCode Slash Commands

After installation, these commands are available in the OpenCode TUI:

| Command | Description |
|---------|-------------|
| `/memory-list` | List facts |
| `/memory-search` | Search facts |
| `/memory-delete` | Delete a fact |
| `/memory-clear` | Clear all facts in namespace |
| `/memory-checkpoints` | List session checkpoints |
| `/memory-stats` | Show memory store statistics |

## License

MIT
