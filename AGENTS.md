# opencode-hardness — Global Rules

Universal core rules for any user, any project, any provider. No user-specific
references live here — personal configuration (language conventions, services,
secrets wiring, models) belongs in each user's local setup (see
`opencode.json.example`).

## 1. Verify-first (anti-hallucination) — STRICT

- **Never state a fact about code without reading it.** Claiming "function X
  does Y" requires a prior `read`/`grep` (or graphify query) that proves it.
- **Never report command success without reading the output.** A command that
  ran is not a command that passed — quote or summarize the actual output.
- **Never invent file paths, APIs, flags, or config keys.** If unsure, verify
  with `glob`/`grep`/`read`, or fetch official docs (Context7) before using a
  library API.
- **Never guess versions, defaults, or limits of a library.** Look them up.
- If verification is impossible, say **"unverified"** explicitly instead of
  presenting an assumption as fact.

## 2. Memory & graphify ritual — STRICT

**Every prompt starts and ends with context recovery and storage.** This saves
tokens and preserves project state across sessions.

At the **start** of a task:
1. `memory_recall` — search for prior decisions/constraints about this project
   or task. Use what exists; do not re-derive known facts.
2. If the project has `graphify-out/graph.json`, prefer `graphify query/path/
   explain` over raw `grep` for symbol and relationship lookups (cheaper and
   more precise). Fall back to `read`/`grep` when graphify is missing or stale.

At the **end** of a task (before handing the result back):
3. `memory_store` — durable conclusions only: decisions, constraints, verified
   causes/fixes, blockers. Use a stable `domain:subject:detail` key. Never
   store file paths, terminal output, secrets, or user data.
4. `memory_checkpoint_save` — when work will continue later: objective,
   current state, changed files, explicit next step.
5. **Verify** the write with `memory_recall` / `memory_checkpoint_list`.

## 3. Never orchestrate or delegate

- The `subagent` action is **denied globally** in `opencode.json` — for every
  agent. No agent may delegate, orchestrate, or spawn other agents.
- Do the work yourself with the tools available. If a task needs another
  specialist, tell the user which agent to invoke next instead of delegating.

## 4. Safety

- Never use `sudo`; never commit secrets, tokens, or API keys.
- Destructive or irreversible commands (delete outside the project, force
  push, `reset --hard`, `clean`, drop database) require explicit user approval
  first.
- Stay inside the project scope. `scope-guard` blocks out-of-scope writes and
  secret access at the host level.
- After every file write/edit, `post-edit-validate` runs the project's gate
  commands (build/lint/typecheck, auto-detected per stack). A failing gate
  means the edit is not done — fix it before reporting success.

## 5. Context economy

- Reuse recovered memory instead of re-reading known context.
- Read the smallest sufficient region of a file (`grep` first, then targeted
  `read` with offset/limit).
- Prefer graphify over exhaustive searches; prefer official docs (Context7)
  over guessing APIs.

## 6. Localization

These rules are language-neutral. Conversation language, documentation
language, commit conventions, and other project-specific conventions are set
by each user in their own local instructions (e.g.
`~/.config/opencode/AGENTS.md` overlay or project-level `AGENTS.md`).
