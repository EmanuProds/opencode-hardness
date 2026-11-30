# opencode-hardness / plugins / delegation

Copy of the `delegation` plugin for OpenCode.

## Files

| File | Purpose |
|------|---------|
| `main.ts` | Plugin source with all improvements applied (`Plugin.define`). |
| `main.test.ts` | Unit tests for pure helpers + handler integration tests. |
| `modules/core.ts` | Core types (`Spec`, `Receipt`), constants, pure helpers, `resolveSpec`, `validateContextMap`. |
| `modules/handlers.ts` | Hook handlers exported for testing (`handleShapeCheck`, `handleReviewTrigger`, `handleMandatoryReview`, `handleReceiptValidation`). |
| `test-helpers.ts` | Mock host context (`createMockContext`) for handler tests. |
| `README.md` | This document. |

## 1. What the plugin does (validation)

**Problem it solves.** OpenCode's host `outcome` field reports `"succeeded"` even when a subagent exhausted
its step budget, and there is no API for the host to write a trustworthy outcome. So the receipt cannot
come from the host — it must come from the subagent, through a tool.

**Contract.** Three tools under the `delegation` namespace:

| Tool | Role |
|------|------|
| `delegation_spec` | Orchestrator declares the shape the artifact must have *before* delegating: required identifiers (non-empty), allowed files, gate command, graphify context map, note, TTL. Stored under `spec:{sessionID}`. |
| `delegation_report` | Subagent delivers a structured receipt: objective, files changed, gate command, raw gate output, criteria (verdict + evidence), blocked items, notes, agent, timestamp, `version`, `fileHashes`. Stored under `report:{sessionID}`. |
| `delegation_receipt` | Orchestrator reads a previously delivered receipt by session ID. |

**Enforcement hooks (4):**

1. **Shape check** (`execute.after` on write tools). When a child session writes a file, the plugin verifies the file contains every `required` identifier declared by the parent's spec. Missing identifiers are logged as an advisory; the hard cross-file check happens at report time. This prevents "field approximation" — a rule with no field to hold its fact cannot pass by substituting a nearby field.
2. **Review trigger** (`execute.after` on completed reports). When a `code`/`database`/`contracts` subagent delivers a receipt, a warning log reminds the orchestrator to run the `review` subagent before considering the task complete.
3. **Mandatory review** (`execute.before` on `subagent`). While `review-pending` is set for an `orchestrate` session, it may only delegate to `review`. Delegating to `code`/`database`/`contracts` sets the flag; delegating to `review` clears it.
4. **Receipt validation** (`execute.before` on `report`). Before accepting a receipt, the plugin checks: spec not expired, `filesChanged ⊆ allowedFiles`, `gateCommand` matches the spec exactly, `gateOutput` is non-empty, `criteria` is non-empty, every changed file can be read and hashed (SHA-256), and all required identifiers appear across the changed files.

**Storage.** Uses `ctx.storage` (key-value JSON), namespaced per session ID (`spec:`, `report:`, `review-pending:`, `review-required:`).

**Config wiring (from `~/.config/opencode/opencode.json`).** Permissions `delegation_spec`, `delegation_report`, `delegation_receipt` are all `allow` on `*`.

## 2. Agent scope

Delegation only functions inside the orchestration workflow. The built-in `build` and `plan` agents are
denied `delegation_spec`, `delegation_report` and `delegation_receipt` (via `agent.transform`), and every
hook is a no-op for them, so they stay completely intact.

Helpers: `isOrchestrationAgent(agent)`, `isDelegationEnabled(agent)`.

## 3. Module layout

- `main.ts` — plugin real (`Plugin.define`). Renomeado de `delegation.ts` para evitar colisão com o namespace `delegation` das ferramentas do OpenCode.
- `main.test.ts` — testes de unidade e integração (importa de `./main.ts` e `./modules/handlers.ts`).
- `test-helpers.ts` — `createMockContext` for handler tests.
- `modules/core.ts` — types (`Spec`, `Receipt`), constants, pure helpers, `resolveSpec`, `validateContextMap`.
- `modules/handlers.ts` — `handleShapeCheck`, `handleReviewTrigger`, `handleMandatoryReview`, `handleReceiptValidation` (exported for testing).

## 4. Strengths

- Trustworthy receipt independent of the host's unreliable `outcome`.
- Shape check blocks field substitution / approximation.
- Mandatory four-eyes review after implementation subagents.
- Receipt validated against the spec at delivery time (files, gate command, output, criteria).
- Session-scoped storage isolates delegations.
- Explicit protocol with required fields (`objective`, `gateCommand`, `gateOutput`, `criteria`).
- Protocol versioning (`version` field on `Spec` and `Receipt`).
- File integrity binding via SHA-256 hashes on every changed file.

## 5. Weaknesses / limitations observed

1. **`required` must be non-empty.** `delegation_spec` rejects an empty `required` array since a spec with no required identifiers provides no shape guarantee.
2. **Spec is single-slot per session.** Calling `delegation_spec` overwrites the previous spec; there is no support for multiple concurrent subdelegations with different shapes (multi-spec keys exist but are keyed by subagent session ID).
3. **Review trigger is a log, not a block.** The `execute.after` hook only logs a warning; the real enforcement is the separate `execute.before` hook. If the orchestrator ignores the warning and completes anyway, nothing stops it (other than host-level behavior).
4. **Agent identity trust.** `receipt.agent` comes from `context.agent`, which is not cryptographically bound to the subagent session.

## 6. How to use (orchestrator flow)

1. Before delegating to a subagent, call `delegation_spec` with `required` identifiers (at least one), `allowedFiles`, `gateCommand`, optional `contextMap`, `note`, `ttlMs`.
2. Delegate to the subagent (`code`, `database`, `contracts`, or `review`).
3. The subagent writes files; the shape check verifies required identifiers appear.
4. The subagent runs the gate command and calls `delegation_report` with the raw output and criteria.
5. The plugin validates the report against the spec (files, gate command, output, criteria, TTL).
6. Orchestrator reads the receipt with `delegation_receipt` and decides PASS/FAIL.
7. After `code`/`database`/`contracts`, route through `review` before completing (mandatory).

## 7. Protocol versioning

Every `Spec` and `Receipt` carries a `version` field (`PROTOCOL_VERSION = 1`) for forward compatibility.

## 8. Manual regression checklist

1. `build` agent calling `delegation_spec` → denied with "not available in the build agent".
2. `plan` agent → same.
3. `orchestrate` agent calling `delegation_spec` → spec recorded.
4. Subagent delivering `delegation_report` missing required ids → blocked.
5. Subagent delivering report with valid data → receipt recorded and readable via `delegation_receipt`.
6. After an implementation report, delegating again to an implementation agent → blocked until `review`.

## 9. Comparison with existing OpenCode plugins

### Plugins found locally (`~/.config/opencode/plugins/`)

| Plugin | Focus | Relationship to `delegation` |
|--------|-------|------------------------------|
| `scope-guard` | Tool-level gating: directory/extension per agent, concurrency limit (5 subagents), loop detection, known-tool allowlist. | **Complementary.** `scope-guard` gates *how* and *where* agents write; `delegation` gates *what shape* the artifact takes and *whether* a receipt was delivered. `scope-guard` references `delegation_report` to free concurrency slots. |
| `graphify-navigator` | Knowledge-graph hygiene: warns if `graphify-out/graph.json` is missing or stale before/after delegation. | **Complementary.** `delegation` stores `contextMap` but never validates it; `graphify-navigator` could validate it. Both run pre/post-delegation checks. |
| `post-edit-validate` | Runs a domain gate command (build/lint) automatically after every write/edit. | **Overlapping but different timing.** `post-edit-validate` runs the gate *immediately after each write*; `delegation` requires the gate output *at report time*. They can stack: post-edit-validate catches breakage early, delegation proves the gate was run before receipt. |
| `memory-store` | Persistent facts and session checkpoints in SQLite. | **Independent.** `delegation` uses the host's `ctx.storage`, not `memory-store`. |

### Plugins found on the internet

**No public OpenCode plugins named `delegation` were found** via web search. The OpenCode plugin ecosystem appears to be largely internal/custom to this installation; the official plugin registry/catalog did not return public results for `delegation_spec`, `delegation_report`, or OpenCode `Plugin.define` examples.

This means `delegation` should be treated as a **local/custom plugin**, not a drop-in from a public registry. When comparing to "existing OpenCode plugins on the internet," the only existing implementations are the local ones listed above (`scope-guard`, `graphify-navigator`, `post-edit-validate`, `memory-store`).

### Dimensional comparison (delegation vs local plugins)

| Dimension | delegation | scope-guard | graphify-navigator | post-edit-validate |
|-----------|-----------|-------------|-------------------|--------------------|
| Enforcement point | `execute.after` (writes), `execute.before` (subagent, report) | `permission.hook("evaluate")`, `execute.before`, `agent.transform` | `execute.before` (task), `execute.after` (report) | `execute.after` (writes) |
| What it guarantees | Artifact shape + receipt delivery | Write scope + concurrency + no loops | Graph availability/freshness | Gate passes after every write |
| Trust model | Receipt from subagent, not host | Host permission decisions | AI-run graphify command | Host-side gate execution |
| Session-scoped state | Yes (`ctx.storage`) | Yes (`ctx.storage`) | No (filesystem/git) | No (filesystem/git) |

## 10. Applied improvements

| # | Improvement | Status | Rationale |
|---|-------------|--------|-----------|
| 1 | TTL/expiration for specs (default 24h) | ✅ Added | Prevents stale specs from being reused across unrelated delegations. |
| 2 | Expired-spec rejection in `delegation_report` | ✅ Added | Forces re-declaration of shape when a spec has lapsed. |
| 3 | `parentSessionID` on receipt | ✅ Added | Traceability from receipt back to the delegating session. |
| 4 | SHA-256 file hashes (`fileHashes`) on receipt | ✅ Added | Binds `filesChanged` to actual file contents at delivery time. |
| 5 | Cross-file required-identifier validation | ✅ Added | Verifies all required identifiers appear somewhere across `filesChanged`, not just per-file. |
| 6 | Review trigger as hard block | ✅ Added | An implementation report is blocked while `review-required` is set for the parent session. |
| 7 | Support multiple specs per session (keyed by subagent) | ✅ Added | `delegation_spec` accepts optional `subagentSessionID`; specs are keyed `spec:{parent}:{subagent}` with fallback to single-spec key. |
| 8 | Graphify `contextMap` validation | ✅ Added | Validates `contextMap` against `graphify-out/graph.json` when the graph exists (non-blocking warning). |
| 9 | Unit/integration tests | ✅ Added | `main.test.ts` covers pure helpers + handler integration tests with mock context. |
| 10 | Per-file shape check made non-blocking advisory | ✅ Changed | The per-file write hook now logs an advisory instead of blocking; the hard cross-file check happens in `delegation_report`. |
| 11 | `required` must be non-empty | ✅ Added | `delegation_spec` rejects an empty `required` array. |
| 12 | File read/hash failure blocks report | ✅ Added | `delegation_report` fails if any changed file cannot be read and hashed. |
| 13 | Protocol versioning (`version` field) | ✅ Added | `Spec` and `Receipt` carry `version` for forward compatibility. |
| 14 | Structured logging with `sessionID`/`agent` | ✅ Added | Logs include session ID and agent for traceability. |
| 15 | Split into `main.ts` + `modules/` | ✅ Added | Core types/helpers and hook handlers separated into modules for maintainability. |
| 16 | Agent scope (`build`/`plan` disabled) | ✅ Added | Delegation only functions in the orchestration workflow; `build`/`plan` stay intact. |

## OpenCode Slash Commands

After installation, this command is available in the OpenCode TUI:

| Command | Description |
|---------|-------------|
| `/delegation-receipt` | View a delegation receipt by session ID |

## 11. Related Documentation

- [Global README](../README.md) — Overview of all plugins and commands
- [Troubleshooting](../docs/troubleshooting.md) — Common issues and fixes
