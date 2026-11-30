// Shared core for the graphify-navigator plugin: types, constants and pure helpers.
// Imported by main.ts (entrypoint) and handlers.ts.

import { existsSync, statSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface PluginOptions {
  graphPath?: string;
  strictMode?: boolean;
  maxGraphAgeMs?: number;
  gitCacheTtlMs?: number;
  autoUpdate?: boolean;
  autoUpdateCommand?: string;
}

export const DEFAULT_AUTO_UPDATE = true;
export const DEFAULT_AUTO_UPDATE_COMMAND = "/graphify --update";

export interface GraphState {
  exists: boolean;
  mtime: Date | null;
  stale: boolean;
  validJson: boolean;
  ageMs: number | null;
  ageHuman: string | null;
  graphPath: string;
}

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

export const PROJECT_MARKERS = [".git/", "graphify-out/graph.json"] as const;

export const DEFAULT_MAX_GRAPH_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DEFAULT_GIT_CACHE_TTL_MS = 30 * 1000; // 30 seconds

/* ------------------------------------------------------------------ */
/* Cache                                                              */
/* ------------------------------------------------------------------ */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TTLCache<T> {
  private cache = new Map<string, CacheEntry<T>>();
  private defaultTtlMs: number;

  constructor(defaultTtlMs: number = DEFAULT_GIT_CACHE_TTL_MS) {
    this.defaultTtlMs = defaultTtlMs;
  }

  get(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs?: number): void {
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
    });
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
  }
}

// Global cache instance for git commit timestamps
export const gitCommitCache = new TTLCache<number>(DEFAULT_GIT_CACHE_TTL_MS);

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

export function resolveOptions(options: unknown): PluginOptions {
  const globalOptions = (options as PluginOptions) ?? {};
  return {
    graphPath: globalOptions.graphPath,
    strictMode: globalOptions.strictMode ?? false,
    maxGraphAgeMs: globalOptions.maxGraphAgeMs ?? DEFAULT_MAX_GRAPH_AGE_MS,
    gitCacheTtlMs: globalOptions.gitCacheTtlMs ?? DEFAULT_GIT_CACHE_TTL_MS,
    autoUpdate: globalOptions.autoUpdate ?? DEFAULT_AUTO_UPDATE,
    autoUpdateCommand: globalOptions.autoUpdateCommand ?? DEFAULT_AUTO_UPDATE_COMMAND,
  };
}

export function formatAge(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function validateGraphJson(graphPath: string): boolean {
  try {
    const content = readFileSync(graphPath, "utf8");
    const parsed = JSON.parse(content);
    // Minimum schema: must have nodes array
    return Array.isArray(parsed.nodes);
  } catch {
    return false;
  }
}

export function runCommand(command: string, cwd: string): string | null {
  try {
    return execSync(command, { cwd, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function findRepoRoot(startDir: string): string | null {
  let dir = startDir;
  while (dir !== "/") {
    if (
      existsSync(dir + "/graphify-out/graph.json") ||
      existsSync(dir + "/.git")
    ) {
      return dir;
    }
    const parent = dir.substring(0, dir.lastIndexOf("/"));
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function isWorktreeGitDir(repoRoot: string): boolean {
  try {
    const gitPath = `${repoRoot}/.git`;
    const stat = statSync(gitPath);
    // In a worktree, .git is a file pointing to the main repo's .git/worktrees/...
    return stat.isFile();
  } catch {
    return false;
  }
}

export function getLatestCommitTime(repoRoot: string, cacheTtlMs: number): Date | null {
  const cacheKey = repoRoot;
  const cached = gitCommitCache.get(cacheKey);
  if (cached !== null) {
    return new Date(cached);
  }

  try {
    const latestCommit = runCommand("git log -1 --format=%ct", repoRoot);
    if (latestCommit) {
      const commitTime = parseInt(latestCommit) * 1000;
      gitCommitCache.set(cacheKey, commitTime, cacheTtlMs);
      return new Date(commitTime);
    }
  } catch {
    // Can't determine git state
  }
  return null;
}

export function getGraphAge(repoRoot: string, options: PluginOptions): GraphState {
  const graphPath = options.graphPath ?? `${repoRoot}/graphify-out/graph.json`;

  if (!existsSync(graphPath)) {
    return {
      exists: false,
      mtime: null,
      stale: true,
      validJson: false,
      ageMs: null,
      ageHuman: null,
      graphPath,
    };
  }

  const stat = statSync(graphPath);
  const mtime = stat.mtime;
  const now = Date.now();
  const ageMs = now - mtime.getTime();
  const ageHuman = formatAge(ageMs);

  const validJson = validateGraphJson(graphPath);

  // Check if graph is older than latest git commit
  let stale = false;
  const commitTime = getLatestCommitTime(repoRoot, options.gitCacheTtlMs ?? DEFAULT_GIT_CACHE_TTL_MS);
  if (commitTime) {
    stale = mtime < commitTime;
  }

  // Also consider stale if older than maxGraphAgeMs (0 means any age is stale)
  if (!stale && options.maxGraphAgeMs !== undefined && ageMs > options.maxGraphAgeMs) {
    stale = true;
  }

  return {
    exists: true,
    mtime,
    stale,
    validJson,
    ageMs,
    ageHuman,
    graphPath,
  };
}

export function matchesIgnorePattern(_path: string, _patterns: string[]): boolean {
  return false;
}