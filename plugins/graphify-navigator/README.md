# @opencode-hardness/graphify-navigator

Ensures the Graphify knowledge graph (`graphify-out/graph.json`) is available and up-to-date before and after subagent delegations.

## Install

Plugins are auto-discovered from `~/.config/opencode/plugins/`. No config needed.

To override defaults, add to your `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "file:///home/emanuel/.config/opencode/plugins/graphify-navigator",
      "options": {
        "strictMode": false,
        "maxGraphAgeMs": 604800000,
        "gitCacheTtlMs": 30000
      }
    }
  ]
}
```

## Module layout

- `main.ts` — plugin entrypoint (`Plugin.define`).
- `main.test.ts` — unit tests for pure helpers (imports from `./modules/core.ts`).
- `modules/core.ts` — shared core: types, constants, pure helpers (options, cache, path/git, validation).
- `modules/handlers.ts` — hook handlers (pre-delegation check, post-delegation reminder).

## Configuration options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `graphPath` | string | `<repoRoot>/graphify-out/graph.json` | Custom path to graph.json |
| `strictMode` | boolean | `false` | Throw errors instead of warnings; blocks delegation |
| `maxGraphAgeMs` | number | `604800000` (7 days) | Max age before graph considered stale |
| `gitCacheTtlMs` | number | `30000` (30s) | TTL for git commit timestamp cache |

## Behavior

Three enforcement points:

1. **Pre-delegation check** (`execute.before` on `task`): Before a subagent is spawned, verifies that `graphify-out/graph.json` exists. If missing, logs a warning to run `/graphify`. If `strictMode: true`, throws an error blocking delegation.

2. **Staleness check**: Compares `graph.json` mtime with the latest git commit timestamp. If the graph is older than the latest commit, warns that it needs `/graphify --update`. Also considers stale if older than `maxGraphAgeMs`. If `strictMode: true`, throws an error blocking delegation.

3. **Post-delegation reminder** (`execute.after` on `delegation_report`): After a subagent delivers a receipt, reminds the orchestrator to run `/graphify --update` to keep the graph current.

## GraphState

The `getGraphAge` function returns a `GraphState` object with:

| Field | Type | Description |
|-------|------|-------------|
| `exists` | boolean | Whether graph.json exists |
| `mtime` | Date \| null | File modification time |
| `stale` | boolean | Whether graph is stale (older than commit or maxGraphAgeMs) |
| `validJson` | boolean | Whether graph.json is valid JSON with `nodes` array |
| `ageMs` | number \| null | Age in milliseconds |
| `ageHuman` | string \| null | Human-readable age (e.g., `2d 5h`, `30m 15s`) |
| `graphPath` | string | Path to the graph file |

## Notes

- Graphify is an AI skill (not a CLI), so the plugin can only check and warn.
- The actual create/update must be done by the AI invoking `/graphify`.
- The plugin walks up the directory tree to find the repo root (looks for `graphify-out/graph.json` or `.git`).
- Supports worktrees (detects `.git` file vs directory).
- No paths are hardcoded; the project root is resolved at runtime from `process.cwd()`.
- Git commit timestamps are cached with TTL to avoid repeated `git log` calls.

## License

MIT