/* ------------------------------------------------------------------ */
/* Scope guard handlers: enforcement logic for permission and tool    */
/* hooks.                                                             */
/* ------------------------------------------------------------------ */

import {
  WRITE_TOOLS,
  READ_TOOLS,
  isKnownTool,
  BUILTIN_POLICIES,
  LOOP_WINDOW_MS,
  MAX_CALLS_PER_TOOL,
  MAX_TOTAL_CALLS,
  CONCURRENT_SUBAGENT_LIMIT,
  STUCK_SLOT_TIMEOUT_MS,
  MAX_ERROR_REPORTS,
  type ToolCallRecord,
  globToRegex,
} from "./core.ts";
import {
  isInsideScope,
  extractWriteTargetsFromShell,
  resolveTargetPath,
  denialMessage,
  resolveStackScopes,
  resolveSecretPathPatterns,
  resolveSecretContentPatterns,
  matchesSecretPath,
  matchesSecretContent,
  denialSecretMessage,
} from "./core.ts";

type SessionGet = (args: { sessionID: string }) => Promise<{ agent?: string; parentID?: string } | undefined>;

type SessionLike = {
  get?: SessionGet;
};

type StorageLike = {
  get?: (key: string) => Promise<unknown>;
  set?: (key: string, value: unknown) => Promise<void>;
};

type AgentLike = {
  transform?: (cb: (editor: { get: (id: string) => { permissions?: unknown[] } | undefined }) => void | Promise<void>) => void;
};

type CtxLike = {
  options?: unknown;
  session?: SessionLike;
  storage?: StorageLike;
  agent?: AgentLike;
};

type EvaluateEvent = {
  effect: string;
  action: string;
  agent?: string;
  resources: string[];
  message?: string;
};

type ToolEvent = {
  tool: string;
  agent?: string;
  sessionID: string;
  input?: Record<string, unknown>;
};

/**
 * 1. The official gate — check directory + extension.
 * Sets event.effect = "deny" and event.message when a write targets a
 * resource outside the agent's scope.
 */
export async function handlePermissionEvaluate(
  ctx: CtxLike,
  event: EvaluateEvent,
  stackScopes: Record<string, { dir: string; exts: string[] }>,
): Promise<void> {
  if (event.effect === "deny") return;
  if (event.action !== "edit" && event.action !== "write") return;
  const scope = stackScopes[event.agent ?? ""];
  if (!scope) return;
  const outside = event.resources
    .map(resolveTargetPath)
    .filter((resource) => !isInsideScope(resource, scope));
  if (outside.length === 0) return;
  event.effect = "deny";
  event.message = denialMessage(event.agent ?? "", scope, outside[0]);
}

/**
 * 1b. Secret access — deny read/write of secret paths and content.
 * Applies to ALL agents (no agent may touch secrets). Blocks immediately
 * with an error. Checked both in permission.hook (path-level) and
 * tool.hook (path + content-level).
 */
export async function handleSecretAccess(
  ctx: CtxLike,
  event: EvaluateEvent | ToolEvent,
  secretPaths: string[],
  secretContents: RegExp[],
  isPermissionEvent: boolean,
  secretContentMaxFileSize: number = 1024 * 1024,
  secretContentExcludePatterns: string[] = [],
): Promise<void> {
  // Collect target paths from the event.
  let targets: string[] = [];
  if (isPermissionEvent) {
    const ev = event as EvaluateEvent;
    targets = (ev.resources ?? []).map(resolveTargetPath);
  } else {
    const ev = event as ToolEvent;
    if (!WRITE_TOOLS.includes(ev.tool) && !READ_TOOLS.includes(ev.tool)) return;
    const input = ev.input;
    if (!input) return;
    if (ev.tool === "shell") {
      const command = typeof input.command === "string" ? input.command : "";
      targets = extractWriteTargetsFromShell(command);
    } else {
      const target =
        typeof input.filePath === "string"
          ? input.filePath
          : typeof input.path === "string"
            ? input.path
            : undefined;
      if (target) targets = [target];
    }
    targets = targets.map(resolveTargetPath);
  }

  // Pre-compile exclude pattern regexes
  const excludeRegexes = secretContentExcludePatterns.map((p) => globToRegex(p));

  // 1. Check paths against secret path patterns.
  for (const target of targets) {
    if (matchesSecretPath(target, secretPaths)) {
      const agent =
        (event as EvaluateEvent).agent ??
        (event as ToolEvent).agent ??
        "unknown";
      throw new Error(denialSecretMessage(agent, target, "path"));
    }
  }

  // 2. For write operations, check content against secret content patterns.
  if (!isPermissionEvent) {
    const ev = event as ToolEvent;
    if (!WRITE_TOOLS.includes(ev.tool)) return;
    const input = ev.input;
    if (!input) return;

    // Check exclude patterns on target path
    const target = targets[0];
    if (target && excludeRegexes.some((regex) => regex.test(target))) {
      return; // Skip secret content check for excluded paths
    }

    let content = "";
    if (ev.tool === "shell") {
      const command = typeof input.command === "string" ? input.command : "";
      content = command;
    } else if (ev.tool === "write") {
      content = typeof input.content === "string" ? input.content : "";
    } else if (ev.tool === "edit") {
      content =
        typeof input.newStr === "string"
          ? input.newStr
          : typeof input.new_text === "string"
            ? input.new_text
            : "";
    } else if (ev.tool === "patch") {
      content = typeof input.patch === "string" ? input.patch : "";
    }

    // Check file size threshold
    if (content.length > secretContentMaxFileSize) {
      return; // Skip secret content check for large content
    }

    if (content) {
      const match = matchesSecretContent(content, secretContents);
      if (match) {
        const agent =
          (event as EvaluateEvent).agent ??
          (event as ToolEvent).agent ??
          "unknown";
        throw new Error(
          `blocked by scope-guard: agent "${agent}" attempted to write ` +
            `secret content matching pattern "${match.pattern}". ` +
            `No agent may write secrets. Stop and report to the orchestrator.`,
        );
      }
    }
  }
}

/**
 * 2a. Write outside agent's area.
 * Throws when a WRITE_TOOL targets a path outside the agent's scope.
 * For `shell`, write targets are extracted from command redirections.
 */
export async function handleToolBeforeWrite(
  ctx: CtxLike,
  event: ToolEvent,
  stackScopes: Record<string, { dir: string; exts: string[] }>,
): Promise<void> {
  if (!WRITE_TOOLS.includes(event.tool)) return;
  const sessionAgent = await ctx.session?.get?.({ sessionID: event.sessionID });
  const scope =
    stackScopes[event.agent ?? ""] ??
    stackScopes[sessionAgent?.agent ?? ""];
  if (!scope) return;
  const input = event.input;
  if (!input) return;
  let targets: string[] = [];
  if (event.tool === "shell") {
    const command = typeof input.command === "string" ? input.command : "";
    targets = extractWriteTargetsFromShell(command);
  } else {
    const target =
      typeof input.filePath === "string"
        ? input.filePath
        : typeof input.path === "string"
          ? input.path
          : undefined;
    if (target) targets = [target];
  }
  for (const target of targets) {
    const resolvedTarget = resolveTargetPath(target);
    const resolvedAgent =
      event.agent ?? sessionAgent?.agent ?? "unknown";
    if (!isInsideScope(resolvedTarget, scope)) {
      throw new Error(denialMessage(resolvedAgent, scope, resolvedTarget));
    }
  }
}

/**
 * 2b. Concurrency limit: an agent can have at most `concurrencyLimit`
 * subagents running concurrently. Count each launched subagent and free
 * the slot when the subagent delivers delegation_report. Stuck slots
 * (no report within STUCK_SLOT_TIMEOUT_MS) are reset.
 */
export async function handleToolBeforeConcurrency(
  ctx: CtxLike,
  event: ToolEvent,
  concurrencyLimit: number,
): Promise<void> {
  if (event.tool !== "subagent") return;
  const session = await ctx.session?.get?.({ sessionID: event.sessionID });
  const agent = session?.agent ?? event.agent ?? "unknown";
  if (agent !== "orchestrate") return;
  const activeKey = `active-subagents:${event.sessionID}`;
  const current = (await ctx.storage?.get?.(activeKey)) ?? 0;
  if (current >= concurrencyLimit) {
    const lastReportKey = `last-report:${event.sessionID}`;
    const lastReport = (await ctx.storage?.get?.(lastReportKey)) ?? 0;
    const now = Date.now();
    if (now - lastReport > STUCK_SLOT_TIMEOUT_MS) {
      // No report for more than 2 minutes: consider slots stuck and reset.
      await ctx.storage?.set?.(activeKey, 0);
      await ctx.storage?.set?.(`error-reports:${event.sessionID}`, 0);
      return;
    }
    throw new Error(
      `blocked by scope-guard: agent "${agent}" already has ${concurrencyLimit} subagents running concurrently. ` +
        `Wait for some to finish (delegation_report) before delegating more.`
    );
  }
  await ctx.storage?.set?.(activeKey, current + 1);
}

/**
 * Free a completed subagent's slot. When a subagent delivers
 * delegation_report, decrement the concurrent subagent counter for the
 * orchestrate parent. Error reports count toward MAX_ERROR_REPORTS.
 */
export async function handleToolBeforeReport(
  ctx: CtxLike,
  event: ToolEvent,
): Promise<void> {
  if (event.tool !== "report" && event.tool !== "delegation.report") return;
  const session = await ctx.session?.get?.({ sessionID: event.sessionID });
  const parentID = session?.parentID;
  if (!parentID) return;
  const parentSession = await ctx.session?.get?.({ sessionID: parentID });
  const parentAgent = parentSession?.agent ?? "unknown";
  if (parentAgent !== "orchestrate") return;

  const verdict = (event.input as Record<string, unknown> | undefined)?.verdict;
  const isErrorReport = typeof verdict === "string" && verdict.toLowerCase() === "fail";

  // Any report frees the concurrency slot.
  const activeKey = `active-subagents:${parentID}`;
  const current = (await ctx.storage?.get?.(activeKey)) ?? 0;
  if (current > 0) {
    await ctx.storage?.set?.(activeKey, current - 1);
  }

  if (isErrorReport) {
    const errKey = `error-reports:${event.sessionID}`;
    const errCount = ((await ctx.storage?.get?.(errKey)) ?? 0) + 1;
    await ctx.storage?.set?.(errKey, errCount);
    if (errCount > MAX_ERROR_REPORTS) {
      throw new Error(
        `blocked by scope-guard: subagent "${event.agent ?? "unknown"}" delivered ${errCount} ` +
          `consecutive error reports (limit ${MAX_ERROR_REPORTS}). Possible execution loop. ` +
          `Stop and report to the orchestrator.`
      );
    }
  } else {
    await ctx.storage?.set?.(`error-reports:${event.sessionID}`, 0);
  }

  // Mark the timestamp of the last report for stuck slot detection.
  await ctx.storage?.set?.(`last-report:${parentID}`, Date.now());
}

/**
 * 2c. Execution loop detection. Track tool calls per session and block
 * when the same subagent repeats the same tool excessively in a time
 * window. Unknown tools (e.g., "finish") are blocked immediately.
 */
export async function handleToolBeforeLoop(
  ctx: CtxLike,
  event: ToolEvent,
  loopWindowMs: number,
  maxCallsPerTool: number,
  maxTotalCalls: number,
  mcpServers: Iterable<string> = [],
): Promise<void> {
  if (!ctx.storage) return;
  const sessionID = event.sessionID;
  const callsKey = `tool-calls:${sessionID}`;
  const now = Date.now();

  const history: ToolCallRecord[] = (await ctx.storage.get(callsKey)) ?? [];
  const recent = history.filter((r) => now - r.timestamp < loopWindowMs);

  // Normalize tool name (dot <-> underscore) before storing the call,
  // so `delegation.report` and `delegation_report` share a bucket.
  const normalizedTool = event.tool.replace(/\./g, "_");
  if (!isKnownTool(event.tool, mcpServers)) {
    throw new Error(
      `blocked by scope-guard: tool "${event.tool}" is not a known OpenCode tool. ` +
        `This may be an execution loop. Check the tool name and try again.`
    );
  }

  recent.push({ tool: normalizedTool, timestamp: now });
  await ctx.storage.set(callsKey, recent);

  const callsOfSameTool = recent.filter((r) => r.tool === normalizedTool).length;
  if (callsOfSameTool > maxCallsPerTool) {
    throw new Error(
      `blocked by scope-guard: tool "${event.tool}" called ${callsOfSameTool} times ` +
        `in the last ${loopWindowMs / 1000}s (limit ${maxCallsPerTool}). ` +
        `Possible execution loop. Stop repeating this tool and report to the orchestrator.`
    );
  }

  if (recent.length > maxTotalCalls) {
    throw new Error(
      `blocked by scope-guard: ${recent.length} tool calls in the last ` +
        `${loopWindowMs / 1000}s (limit ${maxTotalCalls}). ` +
        `Possible execution loop. Stop and report to the orchestrator.`
    );
  }
}

/**
 * 3. Repair the merge order of the built-in agents.
 * Re-applies native policies after global rules are applied, preventing
 * a global `edit -> allow` from silently overriding them.
 */
export async function handleAgentTransform(ctx: CtxLike): Promise<void> {
  if (!ctx.agent?.transform) return;
  await ctx.agent.transform((editor: { get: (id: string) => { permissions?: unknown[] } | undefined }) => {
    for (const [id, policy] of Object.entries(BUILTIN_POLICIES)) {
      const agent = editor.get(id);
      if (!agent) continue;
      agent.permissions = [
        ...(agent.permissions ?? []),
        ...policy,
      ];
    }
  });
}
