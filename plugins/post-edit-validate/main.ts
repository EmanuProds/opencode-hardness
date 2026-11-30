import { Plugin } from "@opencode/plugin";

// Re-export core helpers/constants and handlers so existing imports
// (`./post-edit-validate.ts`) keep working after the split.
export * from "./modules/core.ts";
export * from "./modules/handlers.ts";

import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_BUFFER,
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_TIMEOUT_MS,
  GateResult,
  FileCacheEntry,
  LocalConfig,
  PluginOptions,
  matchesIgnorePattern,
  mergeConfigs,
  readLocalConfig,
  resolveProjectRoot,
  runGateCommand,
  sha256OfFile,
  createLocalConfig,
  domainOf,
} from "./modules/core.ts";
import {
  recordGatePass,
  runGateCommand,
} from "./modules/handlers.ts";
import { globToRegex } from "../scope-guard/modules/core.ts";

/**
 * Post-edit validation — runs the domain gate automatically after every write/edit.
 *
 * When a subagent writes a file, this hook fires and runs the appropriate gate
 * command(s) for the file's domain. If any gate fails, the error is surfaced to
 * the subagent immediately, forcing it to fix the issue before continuing.
 *
 * Configuration is resolved per project:
 *   1. Global options from opencode.json (plugin options).
 *   2. Local ./gate.json at the project root (auto-created if missing).
 *   3. Local config overrides global options.
 *
 * No paths are hardcoded; project roots are resolved from process.cwd() and the
 * edited file's directory at runtime.
 */

// Re-exported for unit tests.
export type { PluginOptions, GateResult, FileCacheEntry, LocalConfig };

export default Plugin.define({
  id: "post-edit-validate",
  async setup(ctx) {
    const globalOptions: PluginOptions = (ctx.options as PluginOptions) ?? {};

    // Resolve project root from cwd (fallback); per-file root is resolved in processEdit.
    const cwdRoot = resolveProjectRoot(process.cwd());
    const localConfig = readLocalConfig(cwdRoot) ?? createLocalConfig(cwdRoot);

    const options: PluginOptions = mergeConfigs(globalOptions, localConfig);

    const gateCommands = options.gateCommands ?? {};
    const projectRoot = options.projectRoot ?? cwdRoot;
    const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const ignorePatterns = options.ignorePatterns ?? [];
    const cacheTTLMs = options.cacheTTLMs ?? DEFAULT_CACHE_TTL_MS;
    const cacheTTLByDomain = options.cacheTTLByDomain ?? {};
    const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
    const maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);

    // Per-file content cache: file path -> { hash, results, lastValidated }
    const fileCache = new Map<string, FileCacheEntry>();

    // Debounce state per file
    const pendingEdits = new Map<string, unknown>();

    // Concurrency gate for running multiple gates in parallel.
    let activeGates = 0;
    const gateQueue: Array<() => void> = [];
    const acquireGate = (): Promise<void> => {
      if (activeGates < maxConcurrency) {
        activeGates++;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        gateQueue.push(() => {
          activeGates++;
          resolve();
        });
      });
    };
    const releaseGate = (): void => {
      activeGates = Math.max(0, activeGates - 1);
      const next = gateQueue.shift();
      if (next) next();
    };

    // Integration with delegation plugin: record that a file passed its gate
    const recordGatePassLocal = (filePath: string, domain: string) => {
      recordGatePass(ctx, filePath, domain);
    };

    async function processEdit(target: string): Promise<void> {
      const p = require("node:path");

      // Resolve project root for this specific file (git root or cwd fallback).
      const absTarget = p.isAbsolute(target)
        ? target
        : p.resolve(process.cwd(), target);
      const fileRoot = resolveProjectRoot(absTarget) || cwdRoot;
      const resolvedRoot = options.projectRoot ?? fileRoot;

      // Ensure local config exists for this file's root and merge it.
      const fileLocalConfig = readLocalConfig(resolvedRoot) ?? createLocalConfig(resolvedRoot);
      const effectiveOptions = mergeConfigs(options, fileLocalConfig);

      const cwd = resolvedRoot;
      const relativeTarget = p.relative(cwd, absTarget).replace(/\\/g, "/");

      // Ignore patterns check
      const effIgnore = effectiveOptions.ignorePatterns ?? [];
      if (
        matchesIgnorePattern(target, effIgnore) ||
        matchesIgnorePattern(relativeTarget, effIgnore)
      ) {
        return;
      }

      const effGateCommands = effectiveOptions.gateCommands ?? {};
      const domain = domainOf(relativeTarget, effGateCommands, resolvedRoot);
      if (!domain) return;

      const commands = effGateCommands[domain];
      if (!commands) return;

      const cmdList = Array.isArray(commands) ? commands : [commands];

      // Compute content hash for cache check
      let currentHash = await sha256OfFile(absTarget);
      if (currentHash === undefined) {
        currentHash = await sha256OfFile(target);
      }
      if (currentHash === undefined) return; // File unreadable, skip

      const cacheKey = absTarget;
      const effectiveCacheTTL =
        effectiveOptions.cacheTTLByDomain?.[domain] ??
        effectiveOptions.cacheTTLMs ??
        cacheTTLMs;
      const cached = fileCache.get(cacheKey);
      
      // Check cache dependencies - if any dependency file has changed, invalidate cache
      let dependenciesChanged = false;
      const cacheDeps = effectiveOptions.cacheDependencies?.[domain];
      if (cacheDeps && cacheDeps.length > 0) {
        for (const depPattern of cacheDepsForUpdate) {
          const regex = globToRegex(depPattern);
          // Check if any file matching the pattern has changed since last validation
          // We can't easily track all files matching a glob, so we check the pattern itself
          // as a simple approach: if the pattern is a specific file, check its hash
          if (!depPattern.includes("*") && !depPattern.includes("?")) {
            try {
              const depPath = require("node:path").resolve(resolvedRoot, depPattern);
              const depHash = await sha256OfFile(depPath);
              if (depHash && cached.dependencyHashes?.[depPattern] !== depHash) {
                dependenciesChanged = true;
                break;
              }
            } catch {
              // Dependency file doesn't exist or can't be read
            }
          }
        }
      }
      
      if (cached && Date.now() - cached.lastValidated < effectiveCacheTTL && !dependenciesChanged) {
        const allPassed = cmdList.every((cmd) => {
          const result = cached.results.get(cmd);
          return result ? result.passed : false;
        });
        if (cached.hash === currentHash && allPassed) {
          // Cache hit — skip re-execution
          return;
        }
      }

      // Acquire concurrency slot before running any gate command.
      await acquireGate();
      const gateStarted = Date.now();
      const results = new Map<string, GateResult>();
      let allPassed = true;

      try {
        for (const cmd of cmdList) {
          const result = await runGateCommand(
            cmd,
            cwd,
            effectiveOptions.timeoutMs ?? defaultTimeoutMs,
            effectiveOptions.maxBuffer ?? maxBuffer
          );
          results.set(cmd, result);
          if (!result.passed) {
            allPassed = false;
            break;
          }
        }
      } finally {
        releaseGate();
      }

      const totalDurationMs = Date.now() - gateStarted;

      // Update cache with dependency hashes
      const dependencyHashes: Record<string, string> = {};
      const cacheDepsForUpdate = effectiveOptions.cacheDependencies?.[domain];
      if (cacheDepsForUpdate && cacheDepsForUpdate.length > 0) {
        for (const depPattern of cacheDepsForUpdate) {
          if (!depPattern.includes("*") && !depPattern.includes("?")) {
            try {
              const depPath = require("node:path").resolve(resolvedRoot, depPattern);
              const depHash = await sha256OfFile(depPath);
              if (depHash) {
                dependencyHashes[depPattern] = depHash;
              }
            } catch {
              // Dependency file doesn't exist or can't be read
            }
          }
        }
      }
      
      fileCache.set(cacheKey, {
        hash: currentHash,
        results,
        lastValidated: Date.now(),
        dependencyHashes,
      });

      // Telemetry: per-command durations and total.
      const metrics = {
        file: target,
        domain,
        totalDurationMs,
        commands: cmdList.map((cmd) => {
          const r = results.get(cmd);
          return {
            command: cmd,
            passed: r ? r.passed : false,
            durationMs: r ? r.durationMs : 0,
            exitCode: r ? r.exitCode : 0,
          };
        }),
        ranAt: Date.now(),
      };
      try {
        ctx.storage.set(`gate-metrics:${target}`, metrics);
      } catch {
        // Storage may not be available in all hosts; non-blocking.
      }

      if (allPassed) {
        // Record gate pass for delegation integration
        recordGatePassLocal(relativeTarget, domain);
        recordGatePassLocal(target, domain);

        await ctx.session.log?.({
          level: "info",
          message:
            `post-edit-validate: gate passed for ${domain} (${cmdList.length} command(s)) on ${target} in ${totalDurationMs}ms`,
        });
      } else {
        const failed = cmdList.find((cmd) => {
          const r = results.get(cmd);
          return r ? !r.passed : false;
        });
        const failedResult = results.get(failed ?? "")!;

        // Gate failed — throw to surface the error to the subagent
        const errorMsg =
          `post-edit-validate: gate FAILED for ${domain}.\n` +
          `Command: ${failedResult.command}\n` +
          `Exit code: ${failedResult.exitCode}\n` +
          `Stdout:\n${failedResult.stdout.slice(0, 2000)}\n` +
          `Stderr:\n${failedResult.stderr.slice(0, 2000)}\n` +
          `File: ${target}\n` +
          `Fix the error before continuing. Do not deliver the receipt until the gate passes.`;

        throw new Error(errorMsg);
      }
    }

    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;
      if (!["edit", "write", "patch"].includes(event.tool)) return;

      const input = event.input as Record<string, unknown> | undefined;
      if (!input) return;
      const target =
        typeof input.filePath === "string"
          ? input.filePath
          : typeof input.path === "string"
            ? input.path
            : typeof input.file === "string"
              ? input.file
              : undefined;
      if (!target) return;

      if (debounceMs > 0) {
        // Debounce: wait, then run only if not superseded by a newer edit.
        const token = {};
        pendingEdits.set(target, token);
        await new Promise((resolve) => setTimeout(resolve, debounceMs));
        if (pendingEdits.get(target) !== token) return;
        pendingEdits.delete(target);
      }

      // Errors from processEdit propagate to the host/subagent.
      await processEdit(target);
    });

    // Cleanup debounce timers on plugin cleanup
    return () => {
      pendingEdits.clear();
      fileCache.clear();
    };
  },
});
