# @opencode-hardness/post-edit-validate

Runs the appropriate domain gate command(s) automatically after every file write/edit. If any gate fails, the error is surfaced to the subagent immediately.

## Install

The plugin is **auto-discovered** by OpenCode when placed in `~/.config/opencode/plugins/`. No `server.js` entrypoint is needed, and no `plugins` entry in `opencode.json` is required for loading.

Optional: pass options via `opencode.json` (only if you need to override defaults):

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/post-edit-validate",
      "options": {
        "timeoutMs": 120000,
        "ignorePatterns": ["*.test.ts", "node_modules/", "dist/", "*.md"],
        "cacheTTLMs": 300000,
        "debounceMs": 0,
        "maxBuffer": 10485760,
        "maxConcurrency": 4
      }
    }
  ]
}
```

## Per-project Configuration (`./gate.json`)

The plugin is project-root aware: it detects the project root from the edited file's directory (searching upward for `.git/`, `package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`) and reads `./gate.json` there. If that file does not exist, the plugin **creates it automatically** with `gateCommands` derived from the detected project markers:

| Marker | Generated gate commands |
|--------|------------------------|
| `package.json` | Uses detected package manager (`bun run lint` / `bunx tsc --noEmit`, or `npm run lint` / `npx tsc --noEmit`, etc.) |
| `go.mod` | `core/` → `go fmt ./...`, `go vet ./...`, `go build ./...` |
| `Cargo.toml` | `src/` → `cargo fmt`, `cargo clippy`, `cargo build` |
| `pyproject.toml` | `src/` → `ruff check`, `ruff format --check`, `mypy .` |

The package manager is auto-detected (`bun`, `npm`, `yarn`, `pnpm`) by checking which binary is available on `PATH`. Project-local config overrides global `opencode.json` options (merged, local wins).

### gate.json Schema

```json
{
  "gateCommands": {
    "src/": ["bunx tsc --noEmit", "bun run lint"],
    "tests/": ["bun test"],
    "contracts/": ["make contracts-lint"]
  },
  "ignorePatterns": ["*.test.ts", "*.spec.ts", "node_modules/", "dist/", "*.md"],
  "cacheTTLMs": 300000,
  "cacheTTLByDomain": {
    "typescript": 60000
  },
  "debounceMs": 500,
  "maxBuffer": 10485760,
  "maxConcurrency": 4,
  "timeoutMs": 120000
}
```

### Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `gateCommands` | object | auto-detected | Map of path prefix → command(s). Runs in order; stops on first failure. |
| `ignorePatterns` | string[] | `["*.test.ts", "node_modules/", "dist/", "*.md"]` | Glob-like patterns to skip gate execution. |
| `cacheTTLMs` | number | `300000` (5 min) | Content cache TTL in ms. Skip re-execution if file hash unchanged within TTL. |
| `cacheTTLByDomain` | object | `{}` | Per-domain cache TTL overrides (prefix → ms). |
| `debounceMs` | number | `0` | Debounce window for rapid edits. Groups edits into single gate run. |
| `maxBuffer` | number | `10485760` (10 MB) | Max stdout/stderr buffer per command. |
| `maxConcurrency` | number | `4` | Max parallel gate executions (queued otherwise). |
| `timeoutMs` | number | `120000` (2 min) | Default timeout per command. |

### Env Var Substitution

Commands support `{env:VAR}` placeholders resolved at runtime:

```json
{
  "gateCommands": {
    "src/": ["npm run lint", "{env:CI_CMD}"]
  }
}
```

## OpenCode Slash Commands

After installation, these commands are available in the OpenCode TUI:

| Command | Description |
|---------|-------------|
| `/gate-metrics` | Show gate metrics summary |
| `/gate-metrics-list` | List all gate metric entries |
| `/gate-metrics-clear` | Clear all stored metrics |

## Features

- **Multiple commands per domain**: Execute an ordered list; stop on first failure.
- **Content caching**: SHA-256 hash per file; skip re-execution if content unchanged within TTL.
- **Ignore patterns**: Skip files matching suffix/prefix patterns (e.g., `*.test.ts`, `node_modules/`).
- **Debounce**: Group rapid successive edits into a single gate run (blocking, errors propagate).
- **Absolute paths**: Project root detected on filesystem, so absolute edited paths work.
- **Custom domains**: Domain detection uses the configured `gateCommands` keys.
- **Detailed errors**: Failed gates surface stdout/stderr and exit code to the subagent.
- **Real glob ignore**: `ignorePatterns` supports full glob syntax when `minimatch` available.
- **Per-domain cache TTL**: Override cache TTL per domain via `cacheTTLByDomain`.
- **Bounded concurrency**: At most `maxConcurrency` gates run in parallel (queued otherwise).
- **Telemetry**: Per-command and total gate duration stored under `gate-metrics:{file}` and logged.
- **Env var substitution**: `{env:VAR}` in commands resolved at runtime.
- **Separate stdout/stderr**: Error output keeps stdout and stderr distinct for debugging.
- **Delegation integration**: Records gate-pass events in `ctx.storage` for cross-plugin verification.

## Project Root Detection

The plugin auto-detects the project root by searching upward from the edited file for:
- `.git/`
- `package.json`
- `go.mod`
- `Cargo.toml`
- `pyproject.toml`

## Behavior

1. After every `edit`, `write`, or `patch`, determine the file's domain by path prefix.
2. Check ignore patterns; skip if matched.
3. Compute SHA-256 content hash; check cache TTL to skip re-execution.
4. Resolve project root (option or auto-detect via project markers).
5. Run each command in order; stop on first failure.
6. On failure, throw a detailed error with stdout/stderr separated.
7. On success, log and record a gate-pass event for delegation integration.

## License

MIT