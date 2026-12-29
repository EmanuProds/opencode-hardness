import { Plugin } from "@opencode/plugin";

// Re-export core helpers/constants so existing imports keep working.
export * from "./modules/core.ts";
export * from "./modules/handlers.ts";

import {
  WRITE_TOOLS,
  READ_TOOLS,
  KNOWN_TOOLS,
  isKnownTool,
  BUILTIN_POLICIES,
  LOOP_WINDOW_MS,
  MAX_CALLS_PER_TOOL,
  MAX_TOTAL_CALLS,
  CONCURRENT_SUBAGENT_LIMIT,
  STUCK_SLOT_TIMEOUT_MS,
  MAX_ERROR_REPORTS,
  type ToolCallRecord,
  type Rule,
  type PluginOptions,
  resolveOptions,
  resolveStackScopes,
  resolveSecretPathPatterns,
  resolveSecretContentPatterns,
  extensionOf,
  normalizePath,
  isInsideScope,
  extractWriteTargetsFromShell,
  resolveTargetPath,
  denialMessage,
} from "./modules/core.ts";
import {
  handlePermissionEvaluate,
  handleSecretAccess,
  handleToolBeforeWrite,
  handleToolBeforeConcurrency,
  handleToolBeforeReport,
  handleToolBeforeLoop,
  handleAgentTransform,
} from "./modules/handlers.ts";

export {
  WRITE_TOOLS,
  READ_TOOLS,
  KNOWN_TOOLS,
  isInsideScope,
  extensionOf,
  normalizePath,
  extractWriteTargetsFromShell,
  resolveTargetPath,
  denialMessage,
  resolveOptions,
  resolveStackScopes,
  resolveSecretPathPatterns,
  resolveSecretContentPatterns,
};
export type { ToolCallRecord, Rule, PluginOptions };

/**
 * Scope guard — the tool-level gate.
 *
 * Three enforcement points, in order of strength:
 *
 *  1. `ctx.permission.hook("evaluate")` — the official one. The event carries the
 *     agent and the resources directly, and the host applies the resulting
 *     effect. This is where an out-of-scope write is denied.
 *  2. `ctx.tool.hook("execute.before")` — the safety net. It throws, and the
 *     host turns the throw into a denial before the tool runs.
 *  3. `ctx.agent.transform` — repairs the host's permission merge order for the
 *     built-in agents, whose native policies land *before* the global rules and
 *     can therefore be overridden by them.
 *
 * A prompt rule is a suggestion. This is not.
 */

export default Plugin.define({
  id: "scope-guard",
  async setup(ctx) {
    const options = resolveOptions(ctx.options);
    const stackScopes = resolveStackScopes(options.stackScopes);
    const secretPaths = resolveSecretPathPatterns(options.denySecretPaths);
    const secretContents = resolveSecretContentPatterns(options.denySecretContent);
    const concurrencyLimit = options.concurrencyLimit ?? CONCURRENT_SUBAGENT_LIMIT;
    const loopWindowMs = options.loopWindowMs ?? LOOP_WINDOW_MS;
    const maxCallsPerTool = options.maxCallsPerTool ?? MAX_CALLS_PER_TOOL;
    const maxTotalCalls = options.maxTotalCalls ?? MAX_TOTAL_CALLS;
    const secretContentMaxFileSize = options.secretContentMaxFileSize ?? 1024 * 1024;
    const secretContentExcludePatterns = options.secretContentExcludePatterns ?? [
      "*.min.js",
      "*.bundle.js",
      "dist/**",
      "build/**",
      "node_modules/**",
    ];

    // 1. The official gate — check directory + extension.
    if (ctx.permission?.hook) {
      await ctx.permission.hook("evaluate", (event) => {
        return handlePermissionEvaluate(ctx, event, stackScopes);
      });
      // 1b. Secret access — deny read/write of secret paths (all agents).
      await ctx.permission.hook("evaluate", (event) => {
        return handleSecretAccess(
          ctx,
          event,
          secretPaths,
          secretContents,
          true,
          secretContentMaxFileSize,
          secretContentExcludePatterns,
        );
      });
    }

    // MCP servers come from the host catalog, so any user's MCP works without
    // a hardcoded allowlist. Refreshed on demand when a tool name is unknown.
    let mcpServers: string[] = [];
    const refreshMcpServers = async () => {
      try {
        const listed = await ctx.mcp?.list?.();
        const entries = Array.isArray(listed) ? listed : listed?.data;
        if (Array.isArray(entries)) {
          mcpServers = entries.map((s) => s.name).filter(Boolean);
        }
      } catch {
        // Catalog unavailable — keep the last known names.
      }
    };
    await refreshMcpServers();

    // 2. The safety net — throws before the tool runs.
    await ctx.tool.hook("execute.before", async (event) => {
      await handleSecretAccess(
        ctx,
        event,
        secretPaths,
        secretContents,
        false,
        secretContentMaxFileSize,
        secretContentExcludePatterns,
      );
      await handleToolBeforeWrite(ctx, event, stackScopes);
      await handleToolBeforeConcurrency(ctx, event, concurrencyLimit);
      await handleToolBeforeReport(ctx, event);
      if (!isKnownTool(event.tool, mcpServers)) {
        await refreshMcpServers();
      }
      await handleToolBeforeLoop(
        ctx, event, loopWindowMs, maxCallsPerTool, maxTotalCalls, mcpServers,
      );
    });

    // 3. Repair the merge order of the built-in agents.
    await handleAgentTransform(ctx);
  },
});
