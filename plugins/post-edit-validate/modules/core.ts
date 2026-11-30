// Shared core for the post-edit-validate plugin: types, constants and pure helpers.
// Imported by main.ts (entrypoint) and handlers.ts.

export const PROJECT_MARKERS = [".git/", "package.json", "go.mod", "Cargo.toml", "pyproject.toml"];

export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_CACHE_TTL_MS = 300_000; // 5 minutes
export const DEFAULT_DEBOUNCE_MS = 0;
export const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024; // 10 MB
export const DEFAULT_MAX_CONCURRENCY = 4;

export type PackageManager = "bun" | "npm" | "yarn" | "pnpm" | "none";

export function detectPackageManager(): PackageManager {
  const { execSync } = require("node:child_process");
  for (const pm of ["bun", "npm", "yarn", "pnpm"]) {
    try {
      execSync(`which ${pm}`, { stdio: "pipe", encoding: "utf8" });
      return pm;
    } catch {
      // not found, try next
    }
  }
  return "none";
}

export function npmLikeCommands(pm: PackageManager): {
  run: string;
  exec: string;
} {
  switch (pm) {
    case "bun":
      return { run: "bun run", exec: "bunx" };
    case "yarn":
      return { run: "yarn", exec: "yarn dlx" };
    case "pnpm":
      return { run: "pnpm run", exec: "pnpm exec" };
    case "npm":
    default:
      return { run: "npm run", exec: "npx" };
  }
}

export interface PluginOptions {
  projectRoot?: string;
  gateCommands?: Record<string, string | string[]>;
  timeoutMs?: number;
  ignorePatterns?: string[];
  cacheTTLMs?: number;
  cacheTTLByDomain?: Record<string, number>;
  debounceMs?: number;
  maxBuffer?: number;
  maxConcurrency?: number;
  /** Glob patterns of files that, when changed, invalidate the cache for a domain. */
  cacheDependencies?: Record<string, string[]>;
}

export interface LocalConfig {
  gateCommands?: Record<string, string | string[]>;
  ignorePatterns?: string[];
  cacheTTLMs?: number;
  cacheTTLByDomain?: Record<string, number>;
  debounceMs?: number;
  maxBuffer?: number;
  maxConcurrency?: number;
  /** Glob patterns of files that, when changed, invalidate the cache for a domain. */
  cacheDependencies?: Record<string, string[]>;
}

export interface GateResult {
  passed: boolean;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs?: number;
}

export interface FileCacheEntry {
  hash: string;
  results: Map<string, GateResult>;
  lastValidated: number;
  dependencyHashes?: Record<string, string>;
}

export function getLocalConfigPath(projectRoot: string): string {
  const path = require("node:path");
  return path.join(projectRoot, "gate.json");
}

export function readLocalConfig(projectRoot: string): LocalConfig | null {
  const fs = require("node:fs");

  const configPath = getLocalConfigPath(projectRoot);
  try {
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed as LocalConfig;
  } catch {
    return null;
  }
}

function defaultGateCommandsForMarkers(markers: string[]): Record<string, string | string[]> {
  const commands: Record<string, string | string[]> = {};
  const pm = detectPackageManager();
  const { run, exec } = npmLikeCommands(pm);

  if (markers.includes("package.json")) {
    if (pm !== "none") {
      commands["interface/web/"] = [`${run} lint`];
      commands["src/"] = [`${exec} tsc --noEmit`];
    }
  }
  if (markers.includes("go.mod")) {
    commands["core/"] = ["go fmt ./...", "go vet ./...", "go build ./..."];
  }
  if (markers.includes("Cargo.toml")) {
    commands["src/"] = ["cargo fmt", "cargo clippy", "cargo build"];
  }
  if (markers.includes("pyproject.toml")) {
    commands["src/"] = ["ruff check", "ruff format --check", "mypy ."];
  }
  return commands;
}

export function createLocalConfig(projectRoot: string): LocalConfig {
  const fs = require("node:fs");
  const path = require("node:path");

  const markers: string[] = [];
  for (const marker of PROJECT_MARKERS) {
    const cleanMarker = marker.replace(/\/$/, "");
    try {
      if (fs.existsSync(path.join(projectRoot, cleanMarker))) {
        markers.push(marker);
      }
    } catch {
      // ignore
    }
  }

  const config: LocalConfig = {
    gateCommands: defaultGateCommandsForMarkers(markers),
    ignorePatterns: ["*.test.ts", "node_modules/", "dist/", "*.md"],
    cacheTTLMs: DEFAULT_CACHE_TTL_MS,
    debounceMs: DEFAULT_DEBOUNCE_MS,
    maxBuffer: DEFAULT_MAX_BUFFER,
    maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  };

  const configPath = getLocalConfigPath(projectRoot);
  const agentsDir = path.dirname(configPath);
  try {
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
  } catch {
    // Non-blocking: if we can't write, runtime config still works.
  }

  return config;
}

export function mergeConfigs(
  globalOptions: PluginOptions,
  localConfig: LocalConfig | null
): PluginOptions {
  const merged: PluginOptions = { ...globalOptions };

  if (!localConfig) return merged;

  if (localConfig.gateCommands) {
    merged.gateCommands = { ...merged.gateCommands, ...localConfig.gateCommands };
  }
  if (localConfig.ignorePatterns) {
    merged.ignorePatterns = localConfig.ignorePatterns;
  }
  if (localConfig.cacheTTLMs !== undefined) {
    merged.cacheTTLMs = localConfig.cacheTTLMs;
  }
  if (localConfig.cacheTTLByDomain) {
    merged.cacheTTLByDomain = { ...merged.cacheTTLByDomain, ...localConfig.cacheTTLByDomain };
  }
  if (localConfig.debounceMs !== undefined) {
    merged.debounceMs = localConfig.debounceMs;
  }
  if (localConfig.maxBuffer !== undefined) {
    merged.maxBuffer = localConfig.maxBuffer;
  }
  if (localConfig.maxConcurrency !== undefined) {
    merged.maxConcurrency = localConfig.maxConcurrency;
  }
  if (localConfig.cacheDependencies) {
    merged.cacheDependencies = { ...merged.cacheDependencies, ...localConfig.cacheDependencies };
  }

  return merged;
}

export function findProjectRoot(startPath: string): string | null {
  const fs = require("node:fs");
  const path = require("node:path");

  let dir = startPath;
  try {
    if (!fs.statSync(dir).isDirectory()) {
      dir = path.dirname(dir);
    }
  } catch {
    dir = path.dirname(dir);
  }

  while (dir && dir !== "/" && dir !== ".") {
    for (const marker of PROJECT_MARKERS) {
      const cleanMarker = marker.replace(/\/$/, "");
      try {
        if (fs.existsSync(dir + "/" + cleanMarker)) {
          return dir;
        }
      } catch {
        // ignore
      }
    }
    const parent = dir.substring(0, dir.lastIndexOf(path.sep === "\\" ? "\\" : "/"));
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return null;
}

export function normalizePath(target: string, projectRoot?: string): string {
  const path = require("node:path");

  if (projectRoot) {
    try {
      const rel = path.relative(
        path.resolve(projectRoot),
        path.resolve(projectRoot, target)
      );
      if (rel && !rel.startsWith("..") && rel !== "") {
        return rel.replace(/\\/g, "/");
      }
    } catch {
      // Fall through to marker-based normalization.
    }
  }

  let p = target.replace(/^\.\//, "").replace(/^\/+/, "");
  for (const marker of PROJECT_MARKERS) {
    const idx = p.indexOf(marker);
    if (idx >= 0) {
      const beforeMarker = p.slice(0, idx).replace(/\/$/, "");
      const lastSlash = beforeMarker.lastIndexOf("/");
      if (lastSlash >= 0) {
        p = p.slice(lastSlash + 1);
      }
      break;
    }
  }
  return p;
}

export function resolveProjectRoot(target: string, configuredRoot?: string): string {
  const path = require("node:path");

  if (configuredRoot) return path.resolve(configuredRoot);

  const absTarget = path.isAbsolute(target)
    ? target
    : path.resolve(process.cwd(), target);

  const root = findProjectRoot(path.dirname(absTarget));
  return root ? path.resolve(root) : process.cwd();
}

export function domainOf(
  target: string,
  domains?: Record<string, unknown> | string[],
  projectRoot?: string
): string | null {
  const prefixes = Array.isArray(domains)
    ? domains
    : domains && typeof domains === "object"
      ? Object.keys(domains)
      : [];

  const normalized = normalizePath(target, projectRoot);
  for (const prefix of prefixes) {
    if (normalized.startsWith(prefix)) return prefix;
  }
  return null;
}

export function matchesIgnorePattern(path: string, patterns: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  const normalized = path.replace(/\\/g, "/");
  return patterns.some((p) => {
    const pattern = p.replace(/\\/g, "/");
    // Real glob support when minimatch is available and pattern uses glob syntax.
    if (/[\\*?\\[\\]{}]/.test(pattern)) {
      try {
        const minimatch = require("minimatch");
        if (minimatch && typeof minimatch === "function") {
          return minimatch(normalized, pattern, {
            dot: true,
            matchBase: true,
          });
        }
        if (minimatch && typeof minimatch.minimatch === "function") {
          return minimatch.minimatch(normalized, pattern, {
            dot: true,
            matchBase: true,
          });
        }
      } catch {
        // Fall through to the built-in matcher below.
      }
    }

    if (pattern.startsWith("*")) {
      const suffix = pattern.slice(1);
      return normalized.endsWith(suffix);
    }
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1);
      return normalized.startsWith(prefix);
    }
    return normalized === pattern || normalized.includes(pattern);
  });
}

export function expandEnvVars(command: string): string {
  return command.replace(/\{env:([A-Z_][A-Z0-9_]*)\}/g, (_match, varName) => {
    return process.env[varName] ?? "";
  });
}

async function sha256OfFile(filePath: string): Promise<string | undefined> {
  try {
    const crypto = await import("node:crypto");
    const fs = await import("node:fs/promises");
    const contents = await fs.readFile(filePath);
    return crypto.createHash("sha256").update(contents).digest("hex");
  } catch {
    return undefined;
  }
}

export { sha256OfFile };
