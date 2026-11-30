# @opencode-hardness/scope-guard

Tool-level gate for OpenCode: enforces directory/extension scopes per agent, concurrency limits, loop detection, and known-tool allowlist.

## Install

Plugin is **auto-discovered** from `~/.config/opencode/plugins/`. No config needed.

Optional: pass options via `opencode.json` (only if needed):

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/scope-guard",
      "options": {}
    }
  ]
}
```

## Module layout

- `main.ts` — plugin real (`Plugin.define`).
- `main.test.ts` — unit + hook tests (imports from `./main.ts`).
- `modules/core.ts` — types, constants, pure helpers (`WRITE_TOOLS`, `READ_TOOLS`, `KNOWN_TOOLS`, `BUILTIN_POLICIES`, loop/concurrency limits, `PluginOptions`, `resolveOptions`, `resolveStackScopes`, `resolveSecretPathPatterns`, `resolveSecretContentPatterns`, `matchesSecretPath`, `matchesSecretContent`, `extensionOf`, `normalizePath`, `isInsideScope`, `extractWriteTargetsFromShell`, `resolveTargetPath`, `denialMessage`, `denialSecretMessage`).
- `modules/handlers.ts` — enforcement logic (`handlePermissionEvaluate`, `handleSecretAccess`, `handleToolBeforeWrite`, `handleToolBeforeConcurrency`, `handleToolBeforeReport`, `handleToolBeforeLoop`, `handleAgentTransform`).

## Enforcement Points (in order of strength)

1. **`ctx.permission.hook("evaluate")`** — Official gate. Denies out-of-scope writes at the host permission level.
2. **`ctx.tool.hook("execute.before")`** — Safety net. Throws before the tool runs if write is out of scope.
3. **`ctx.agent.transform`** — Repairs the host's permission merge order for built-in agents.

## Scope Rules

O scope-guard **não assume nenhuma estrutura de diretório**. Os scopes devem ser configurados pelo usuário via plugin option `stackScopes` em `opencode.json`, tornando o plugin compatível com qualquer projeto.

Se nenhum scope for informado para um agente, esse agente não fica sujeito a restrição de diretório/extensão pelo scope-guard.

Um `dir` vazio restringe apenas por extensão (ex.: docs pode escrever qualquer `.md` em qualquer lugar).

## Secret Access Blocking

The scope-guard **blocks all agents from reading or writing secrets**. This is absolute — no agent (including `orchestrate`) may access secret paths or write secret content. This cannot be disabled.

### Secret Paths (default blocked)

| Pattern | Example |
|---------|---------|
| `~/.ssh/**` | `~/.ssh/id_rsa`, `~/.ssh/config` |
| `~/.config/opencode/secrets/**` | `~/.config/opencode/secrets/api.key` |
| `~/.aws/**` | `~/.aws/credentials`, `~/.aws/config` |
| `*.env` | `.env`, `.env.local`, `.env.production` |
| `*.pem` | `server.pem` |
| `*.key`, `*.key.*` | `id_rsa`, `signing.key` |
| `id_rsa`, `id_ed25519`, `id_ecdsa`, `id_dsa` | SSH private keys |
| `*.crt`, `*.p12`, `*.pfx` | Certificates |

### Secret Content Patterns (default blocked)

Content matching any of these regex patterns is blocked from being written:

| Pattern | Example |
|---------|---------|
| `AKIA[0-9A-Z]{16}` | AWS Access Key ID |
| `sk-proj-[a-zA-Z0-9_-]{80,}` | OpenAI project-scoped key |
| `sk-[a-zA-Z0-9]{48}` | OpenAI API key |
| `sk-ant-[a-zA-Z0-9\-_]{90,}` | Anthropic API key |
| `gh[pousr]_[a-zA-Z0-9_]{36,}` | GitHub PAT |
| `github_pat_[a-zA-Z0-9]{82}` | GitHub fine-grained PAT |
| `sk_live_[a-zA-Z0-9]{24,}` | Stripe live secret key |
| `AIza[0-9A-Za-z\-_]{35}` | Google API key |
| `-----BEGIN ... PRIVATE KEY-----` | PEM private keys |
| `(api_key|password|secret|token)\s[:=]\s["'][^"']{8,}["']` | Generic assignments |

### Configuration

These can be overridden via `opencode.json` plugin `options`:

| Option | Default | Description |
|--------|---------|-------------|
| `denySecretPaths` | (see table above) | Glob patterns of paths no agent may access. |
| `denySecretContent` | (see table above) | Regex patterns of content no agent may write. |

### Example: custom secret paths

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/scope-guard",
      "options": {
        "denySecretPaths": [
          "~/.ssh/**",
          "~/.config/opencode/secrets/**",
          "~/.aws/**",
          "*.env",
          "*.pem",
          "*.key",
          "~/my-secrets/**"
        ],
        "denySecretContent": [
          "AKIA[0-9A-Z]{16}",
          "sk-proj-[a-zA-Z0-9_-]{80,}",
          "-----BEGIN .* PRIVATE KEY-----"
        ]
      }
    }
  ]
}
```

## Concurrency Control

- `orchestrate` can have at most **5 subagents** running concurrently (configurable via `concurrencyLimit`).
- Tracks each launched subagent and frees the slot when `delegation_report` is delivered.
- Stuck slot recovery: if no report for 2 minutes, resets counter.

## Loop Detection

- Max 30 calls of the same tool per minute per session (configurable via `maxCallsPerTool`).
- Max 200 total tool calls per minute per session (configurable via `maxTotalCalls`).
- Unknown tools (e.g., "finish") blocked immediately.

## Built-in Agent Policy Repair

Re-applies native policies of built-in agents (build, plan, explore, general, title, summary) after global rules are applied, preventing silent override.

## Configuration

Options are passed via `opencode.json` plugin `options`:

| Option | Default | Description |
|--------|---------|-------------|
| `concurrencyLimit` | `5` | Max concurrent subagents for `orchestrate`. |
| `loopWindowMs` | `60000` | Time window (ms) for loop detection. |
| `maxCallsPerTool` | `30` | Max calls of the same tool per window. |
| `maxTotalCalls` | `200` | Max total calls per window. |
| `stackScopes` | `undefined` | Per-agent directory prefix + allowed extensions. **Required** to enable directory/extension scoping. |

### Example: custom scopes for a project

```json
{
  "plugins": [
    {
      "package": "file:///path/to/opencode-hardness/plugins/scope-guard",
      "options": {
        "stackScopes": {
          "orchestrate": { "dir": ".tmp/plans", "exts": [".md"] },
          "review": { "dir": ".tmp/fix", "exts": [".md"] },
          "code": { "dir": "src/", "exts": [".ts", ".tsx", ".js", ".jsx"] },
          "database": { "dir": "db/migrations/", "exts": [".sql"] },
          "docs": { "dir": "docs/", "exts": [".md"] }
        },
        "concurrencyLimit": 3
      }
    }
  ]
}
```

## OpenCode Slash Commands

After installation, this command is available in the OpenCode TUI:

| Command | Description |
|---------|-------------|
| `/scope-check` | Check if a path is allowed for an agent |

## License

MIT
