# @opencode-hardness/post-edit-validate

Runs the appropriate domain gate command(s) automatically after every file write/edit. If any gate fails, the error is surfaced to the subagent immediately.

## Install

The plugin is auto-discovered by OpenCode when placed in `~/.config/opencode/plugins/`. No `server.js` entrypoint is needed.

Add to your `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/post-edit-validate",
      "options": {
        "gateCommands": {},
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

## Per-project configuration (`./agents/opencode.json`)

The plugin is project-root aware: it detects the project root from the edited file's directory (searching upward for `.git/`, `package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`) and reads `./agents/opencode.json` there. If that file does not exist, the plugin creates it automatically with `gateCommands` derived from the detected project markers:

| Marker | Generated gate commands |
|--------|------------------------|
| `package.json` | `interface/web/` → `npm run lint`; `src/` → `npx tsc --noEmit` |
| `go.mod` | `core/` → `go fmt ./...`, `go vet ./...`, `go build ./...` |
| `Cargo.toml` | `src/` → `cargo fmt`, `cargo clippy`, `cargo build` |
| `pyproject.toml` | `src/` → `ruff check`, `ruff format --check`, `mypy .` |

Project-local config overrides global `opencode.json` options (merged, local wins).

## File structure

```
plugins/post-edit-validate/
├── main.ts                  → Plugin.define() (export default)
├── main.test.ts             → unit tests
├── modules/
│   ├── core.ts              → types, constants, pure helpers
│   └── handlers.ts          → gate execution, delegation integration
└── README.md
```

## Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `projectRoot` | string | auto-detected | Project root directory |
| `gateCommands` | object | see table above | Map of domain prefix to command(s) (string or array) |
| `timeoutMs` | number | 120000 | Default timeout in ms per command |
| `ignorePatterns` | string[] | [] | Glob-like suffix/prefix patterns to skip |
| `cacheTTLMs` | number | 300000 | Content cache TTL in ms per file (0 = disabled) |
| `cacheTTLByDomain` | object | {} | Per-domain cache TTL overrides (domain prefix -> ms) |
| `debounceMs` | number | 0 | Debounce window in ms for rapid edits (0 = disabled) |
| `maxBuffer` | number | 10485760 | Max stdout/stderr buffer in bytes per command |
| `maxConcurrency` | number | 4 | Max number of gates running in parallel |

## Features

- **Multiple commands per domain**: Execute an ordered list; stop on first failure.
- **Content caching**: SHA-256 hash per file; skip re-execution if content unchanged within TTL.
- **Ignore patterns**: Skip files matching suffix/prefix patterns (e.g., `*.test.ts`, `node_modules/`).
- **Debounce**: Group rapid successive edits into a single gate run (blocking, errors propagate).
- **Absolute paths**: Project root is detected on the filesystem, so absolute edited paths work.
- **Custom domains**: Domain detection uses the configured `gateCommands` keys.
- **Detailed errors**: Failed gates surface stdout/stderr and exit code to the subagent.
- **Real glob ignore**: `ignorePatterns` supports full glob syntax when `minimatch` is available.
- **Per-domain cache TTL**: Override cache TTL per domain via `cacheTTLByDomain`.
- **Bounded concurrency**: At most `maxConcurrency` gates run in parallel (queued otherwise).
- **Telemetry**: Per-command and total gate duration stored under `gate-metrics:{file}` and logged.
- **Env var substitution**: `{env:VAR}` in commands is resolved at runtime.
- **Separate stdout/stderr**: Error output keeps stdout and stderr distinct for easier debugging.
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
