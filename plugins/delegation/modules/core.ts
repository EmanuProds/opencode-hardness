// Shared core for the delegation plugin: types, constants and pure helpers.
// Imported by main.ts (entrypoint) and handlers.ts.

interface Spec {
  version?: number;
  required: string[];
  note: string;
  contextMap?: string;
  allowedFiles?: string[];
  gateCommand?: string;
  createdAt: number;
  ttlMs?: number;
}

interface Receipt {
  version?: number;
  objective: string;
  filesChanged: string[];
  gateCommand: string;
  gateOutput: string;
  criteria: { criterion: string; verdict: string; evidence: string }[];
  blocked: string[];
  notes: string;
  agent: string;
  recordedAt: number;
  parentSessionID?: string;
  fileHashes?: Record<string, string>;
}

export type { Spec, Receipt };

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Protocol version stamped on every spec and receipt for forward compatibility.
const PROTOCOL_VERSION = 1;

const WRITE_TOOLS = ["edit", "write", "patch"];
// Mutable so callers (and tests) can override the set of implementation agents
// that trigger the mandatory review flow.
let IMPLEMENTATION_AGENTS = ["code", "database", "contracts"];

export function getImplementationAgents(): string[] {
  return [...IMPLEMENTATION_AGENTS];
}

export function setImplementationAgents(agents: string[]): void {
  IMPLEMENTATION_AGENTS = [...agents];
}

// Agents that are part of the orchestration workflow (orchestrate + its
// subagents). Delegation only functions for these; the built-in `build` and
// `plan` agents stay completely untouched.
const ORCHESTRATION_AGENTS = ["orchestrate", "code", "database", "contracts", "review"];
// Agents for which delegation is explicitly disabled, so they remain intact.
const NON_ORCHESTRATION_AGENTS = ["build", "plan"];

export {
  DEFAULT_TTL_MS,
  PROTOCOL_VERSION,
  WRITE_TOOLS,
  IMPLEMENTATION_AGENTS,
  ORCHESTRATION_AGENTS,
  NON_ORCHESTRATION_AGENTS,
};

// (already exported via function declarations above)

export function isOrchestrationAgent(agent: unknown): boolean {
  return typeof agent === "string" && ORCHESTRATION_AGENTS.includes(agent);
}

export function isDelegationEnabled(agent: unknown): boolean {
  if (typeof agent !== "string") return true;
  return !NON_ORCHESTRATION_AGENTS.includes(agent);
}

export function targetOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const args = input as Record<string, unknown>;
  for (const key of ["filePath", "path", "file"]) {
    if (typeof args[key] === "string" && args[key].length > 0) return args[key];
  }
  return undefined;
}

export function missingRequiredIdentifiers(
  source: string,
  required: string[]
): string[] {
  return required.filter((identifier) => !source.includes(identifier));
}

export function validateCriteria(criteria: unknown): boolean {
  if (!Array.isArray(criteria) || criteria.length === 0) return false;
  return criteria.every(
    (entry) =>
      entry &&
      typeof entry === "object" &&
      typeof (entry as { criterion?: unknown }).criterion === "string" &&
      (entry as { criterion: string }).criterion.trim().length > 0 &&
      typeof (entry as { verdict?: unknown }).verdict === "string" &&
      typeof (entry as { evidence?: unknown }).evidence === "string"
  );
}

/**
 * Convert a glob pattern to a regex for matching file paths.
 * Supports ** (any subdirectory) and * (any character except /).
 */
function globToRegex(glob: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < glob.length) {
    if (glob[i] === "*" && glob[i + 1] === "*") {
      regex += ".*";
      i += 2;
      if (glob[i] === "/") i++;
    } else if (glob[i] === "*") {
      regex += "[^/]*";
      i++;
    } else if (glob[i] === "?") {
      regex += "[^/]";
      i++;
    } else if (".^$+{}[]()|\\".includes(glob[i])) {
      regex += "\\" + glob[i];
      i++;
    } else {
      regex += glob[i];
      i++;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

export function validateAllowedFiles(
  filesChanged: string[],
  allowedFiles: string[] | undefined
): string[] {
  if (!allowedFiles || allowedFiles.length === 0) return [];
  const regexes = allowedFiles.map((af) => globToRegex(af));
  return filesChanged.filter(
    (f) => !regexes.some((regex) => regex.test(f))
  );
}

export function validateGateCommand(
  gateCommand: string,
  specGateCommand: string | undefined
): string | undefined {
  if (!specGateCommand) return undefined;
  if (gateCommand.trim() !== specGateCommand.trim()) {
    return `gateCommand "${gateCommand}" does not match spec "${specGateCommand}"`;
  }
  return undefined;
}

export function isSpecExpired(spec: Spec): boolean {
  if (!spec.ttlMs) return false;
  return Date.now() - spec.createdAt > spec.ttlMs;
}

const specKey = (sessionID: string) => `spec:${sessionID}`;
const specKeyFor = (parentID: string, subagentID: string) =>
  `spec:${parentID}:${subagentID}`;
const reportKey = (sessionID: string) => `report:${sessionID}`;
const reviewPendingKey = (sessionID: string) => `review-pending:${sessionID}`;
const reviewRequiredKey = (parentSessionID: string, subagentSessionID: string) =>
  `review-required:${parentSessionID}:${subagentSessionID}`;

export { specKey, specKeyFor, reportKey, reviewPendingKey, reviewRequiredKey };

export async function sha256OfFile(path: string): Promise<string | undefined> {
  try {
    const crypto = await import("node:crypto");
    const fs = await import("node:fs/promises");
    const pathMod = await import("node:path");
    const resolved = pathMod.resolve(path);
    const contents = await fs.readFile(resolved);
    return crypto.createHash("sha256").update(contents).digest("hex");
  } catch {
    return undefined;
  }
}

export async function readFileIfPossible(path: string): Promise<string | undefined> {
  try {
    const fs = await import("node:fs/promises");
    return await fs.readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function resolveSpec(
  ctx: { storage: { get: (key: string) => Promise<Spec | undefined> } },
  parentSessionID: string | undefined,
  subagentSessionID: string
): Promise<Spec | undefined> {
  if (parentSessionID) {
    const multi = await ctx.storage.get<Spec>(
      specKeyFor(parentSessionID, subagentSessionID)
    );
    if (multi) return multi;
    const single = await ctx.storage.get<Spec>(specKey(parentSessionID));
    if (single) return single;
  }
  return ctx.storage.get<Spec>(specKey(subagentSessionID));
}

export async function validateContextMap(
  contextMap: string | undefined,
  ctx: {
    session: { log?: (entry: { level: string; message: string }) => void };
  }
): Promise<void> {
  if (!contextMap) return;
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const cwd = process.cwd();
  let dir = cwd;
  let graphPath: string | null = null;
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "graphify-out", "graph.json");
    try {
      await fs.access(candidate);
      graphPath = candidate;
      break;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  if (!graphPath) {
    await ctx.session.log?.({
      level: "warn",
      message:
        "delegation: contextMap declared but graphify-out/graph.json not found. " +
        "Run /graphify to create the knowledge graph before delegating.",
    });
    return;
  }
  const graphContents = await fs.readFile(graphPath, "utf8");
  const pathMatches = contextMap.match(/[A-Za-z0-9_./-]+\.[a-zA-Z0-9]+/g) ?? [];
  const missing = pathMatches.filter((p) => !graphContents.includes(p));
  if (missing.length > 0) {
    await ctx.session.log?.({
      level: "warn",
      message:
        `delegation: contextMap references path(s) not found in graphify-out/graph.json: ${missing.join(", ")}. ` +
        "Run /graphify --update to refresh the knowledge graph.",
    });
  }
}