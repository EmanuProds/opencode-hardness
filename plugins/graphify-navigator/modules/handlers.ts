// Hook handlers for the graphify-navigator plugin.
// Imported by main.ts (entrypoint).

import type { Plugin, PluginContext } from "@opencode/plugin";

import {
  findRepoRoot,
  getGraphAge,
  isWorktreeGitDir,
  runCommand,
  type PluginOptions,
  type GraphState,
} from "./core.ts";

/* ------------------------------------------------------------------ */
/* Pre-delegation check handler                                       */
/* ------------------------------------------------------------------ */

export async function handlePreDelegationCheck(
  ctx: PluginContext,
  options: PluginOptions
): Promise<void> {
  await ctx.tool.hook("execute.before", async (event) => {
    if (event.tool !== "task") return;

    const repoRoot = findRepoRoot(process.cwd());
    if (!repoRoot) return;

    const state = getGraphAge(repoRoot, options);

    // Handle worktree case
    const worktreeNote = isWorktreeGitDir(repoRoot) ? " (worktree detected)" : "";

    if (!state.exists) {
      const message =
        `graphify-navigator: ${state.graphPath} not found. ` +
        `Run /graphify to create the knowledge graph before delegating tasks. ` +
        `Subagents will use grep/glob instead of graphify query for navigation.${worktreeNote}`;

      await ctx.session.log?.({
        level: options.strictMode ? "error" : "warn",
        message,
      });

      if (options.strictMode) {
        throw new Error(`Graphify graph not found at ${state.graphPath}. Run /graphify first.`);
      }
      return;
    }

    if (!state.validJson) {
      const message =
        `graphify-navigator: ${state.graphPath} exists but contains invalid JSON or missing 'nodes' array. ` +
        `Run /graphify --update to regenerate.${worktreeNote}`;

      await ctx.session.log?.({
        level: options.strictMode ? "error" : "warn",
        message,
      });

      if (options.strictMode) {
        throw new Error(`Invalid Graphify graph at ${state.graphPath}. Run /graphify --update.`);
      }
      return;
    }

    if (state.stale) {
      const ageInfo = state.ageHuman ? ` (age: ${state.ageHuman})` : "";
      const message =
        `graphify-navigator: graph.json is stale${ageInfo} (last updated ${state.mtime?.toISOString()}). ` +
        `Run /graphify --update before delegating to ensure accurate navigation.${worktreeNote}`;

      await ctx.session.log?.({
        level: options.strictMode ? "error" : "warn",
        message,
      });

      if (options.strictMode) {
        throw new Error(`Stale Graphify graph at ${state.graphPath}. Run /graphify --update.`);
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Post-delegation reminder handler                                   */
/* ------------------------------------------------------------------ */

export async function handlePostDelegationReminder(
  ctx: PluginContext,
  options: PluginOptions
): Promise<void> {
  await ctx.tool.hook("execute.after", async (event) => {
    if (event.status !== "completed") return;
    if (event.tool !== "delegation_report" && event.tool !== "delegation.report") return;

    const repoRoot = findRepoRoot(process.cwd());
    if (!repoRoot) return;

    const worktreeNote = isWorktreeGitDir(repoRoot) ? " (worktree)" : "";

    // Auto-update if enabled - /graphify is a skill, not a shell command
    if (options.autoUpdate) {
      const command = options.autoUpdateCommand ?? "/graphify --update";
      await ctx.session.log?.({
        level: "info",
        message:
          `graphify-navigator: task completed. Auto-update enabled. ` +
          `Run ${command} to keep the knowledge graph current for the next delegation.${worktreeNote}`,
      });
    } else {
      // Just remind
      await ctx.session.log?.({
        level: "info",
        message:
          `graphify-navigator: task completed. Run /graphify --update to keep the ` +
          `knowledge graph current for the next delegation.${worktreeNote}`,
      });
    }
  });
}