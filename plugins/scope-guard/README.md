# @opencode-hardness/scope-guard

Tool-level gate for OpenCode: enforces directory/extension scopes per agent, concurrency limits, loop detection, and known-tool allowlist.

## Install

Add to your `opencode.json`:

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
- `functional.test.ts` — functional validation tests.
- `modules/core.ts` — types, constants, pure helpers (`WRITE_TOOLS`, `KNOWN_TOOLS`, `BUILTIN_POLICIES`, loop/concurrency limits, `PluginOptions`, `resolveOptions`, `resolveStackScopes`, `extensionOf`, `normalizePath`, `isInsideScope`, `extractWriteTargetsFromShell`, `resolveTargetPath`, `denialMessage`).
- `modules/handlers.ts` — enforcement logic (`handlePermissionEvaluate`, `handleToolBeforeWrite`, `handleToolBeforeConcurrency`, `handleToolBeforeReport`, `handleToolBeforeLoop`, `handleAgentTransform`).

## Enforcement Points (in order of strength)

1. **`ctx.permission.hook("evaluate")`** — Official gate. Denies out-of-scope writes at the host permission level.
2. **`ctx.tool.hook("execute.before")`** — Safety net. Throws before the tool runs if write is out of scope.
3. **`ctx.agent.transform`** — Repairs the host's permission merge order for built-in agents.

## Scope Rules

O scope-guard **não assume nenhuma estrutura de diretório**. Os scopes devem ser configurados pelo usuário via plugin option `stackScopes` em `opencode.json`, tornando o plugin compatível com qualquer projeto.

Se nenhum scope for informado para um agente, esse agente não fica sujeito a restrição de diretório/extensão pelo scope-guard.

Um `dir` vazio restringe apenas por extensão (ex.: docs pode escrever qualquer `.md` em qualquer lugar).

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

## License

MIT
