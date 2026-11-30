import { Plugin } from "@opencode/plugin";

import { findRepoRoot, getGraphAge, type PluginOptions, type GraphState } from "./modules/core.ts";
import { handlePreDelegationCheck, handlePostDelegationReminder } from "./modules/handlers.ts";

export { findRepoRoot, getGraphAge } from "./modules/core.ts";
export type { PluginOptions, GraphState } from "./modules/core.ts";

/**
 * Graphify navigator — ensures the knowledge graph is available and up-to-date.
 *
 * Three enforcement points:
 *
 *  1. Pre-delegation check: before a subagent is spawned, verify that
 *     graphify-out/graph.json exists. If it doesn't, warn the orchestrator.
 *  2. Staleness check: compare graph.json mtime with the latest git commit.
 *     If the graph is older than the latest commit, warn that it needs --update.
 *  3. Post-delegation reminder: after a subagent delivers a receipt, remind
 *     the orchestrator to run /graphify --update to keep the graph current.
 *
 * Graphify is an AI skill (not a CLI), so the plugin can only check and warn.
 * The actual create/update must be done by the AI invoking /graphify.
 */

export default Plugin.define({
  id: "graphify-navigator",
  async setup(ctx) {
    const options = (ctx.options as PluginOptions ?? {});

    // 1. Pre-delegation: check graphify state when a task is spawned.
    await handlePreDelegationCheck(ctx, options);

    // 2. Post-delegation: remind or auto-update graphify after a subagent delivers a receipt.
    await handlePostDelegationReminder(ctx, options);
  },
});