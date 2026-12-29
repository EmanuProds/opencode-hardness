/* ------------------------------------------------------------------ */
/* Scope guard core: types, constants and pure helpers.               */
/* ------------------------------------------------------------------ */

import path from "node:path";

/**
 * Scopes por agente: diretório prefixo + extensões permitidas.
 *
 * O scope-guard NÃO assume nenhuma estrutura de diretório. Os scopes devem
 * ser configurados pelo usuário via plugin option `stackScopes` em
 * opencode.json, tornando o plugin compatível com qualquer projeto.
 *
 * Se nenhum scope for informado para um agente, esse agente não fica sujeito
 * a restrição de diretório/extensão pelo scope-guard.
 *
 * Um `dir` vazio restringe apenas por extensão (ex.: docs pode escrever
 * qualquer .md em qualquer lugar).
 */
export interface PluginOptions {
  concurrencyLimit?: number;
  loopWindowMs?: number;
  maxCallsPerTool?: number;
  maxTotalCalls?: number;
  /** Scopes por agente: diretório prefixo + extensões permitidas. */
  stackScopes?: Record<string, { dir: string; exts: string[] }>;
  /**
   * Caminhos (glob patterns) que nenhum agente pode acessar para leitura ou
   * escrita. Exemplos: ~/.ssh/**, ~/.config/opencode/secrets/**, ~/.aws/**,
   * *.env, *.pem, *.key.
   */
  denySecretPaths?: string[];
  /**
   * Padrões regex de conteúdo proibido (secrets hardcoded). Se um arquivo
   * conter qualquer um desses padrões, acesso é negado.
   */
  denySecretContent?: string[];
  /**
   * Arquivos maiores que este tamanho (em bytes) não serão escaneados por
   * padrões de secret no conteúdo. Default: 1MB.
   */
  secretContentMaxFileSize?: number;
  /**
   * Glob patterns de arquivos que devem ser excluídos do escaneamento de
   * conteúdo de secret (ex.: *.min.js, *.bundle.js, dist/**).
   */
  secretContentExcludePatterns?: string[];
}

export function resolveOptions(options: unknown): PluginOptions {
  const globalOptions = (options as PluginOptions) ?? {};
  return {
    concurrencyLimit: globalOptions.concurrencyLimit,
    loopWindowMs: globalOptions.loopWindowMs,
    maxCallsPerTool: globalOptions.maxCallsPerTool,
    maxTotalCalls: globalOptions.maxTotalCalls,
    stackScopes: globalOptions.stackScopes,
    denySecretPaths: globalOptions.denySecretPaths,
    denySecretContent: globalOptions.denySecretContent,
    secretContentMaxFileSize: globalOptions.secretContentMaxFileSize ?? 1024 * 1024, // 1MB default
    secretContentExcludePatterns: globalOptions.secretContentExcludePatterns ?? [
      "*.min.js",
      "*.bundle.js",
      "dist/**",
      "build/**",
      "node_modules/**",
    ],
  };
}

export const LOOP_WINDOW_MS = 60_000; // 1 minute
export const MAX_CALLS_PER_TOOL = 30; // max calls of the same tool in the window
export const MAX_TOTAL_CALLS = 200; // max total calls in the window
export const CONCURRENT_SUBAGENT_LIMIT = 5; // orchestrate subagent limit
export const STUCK_SLOT_TIMEOUT_MS = 120_000; // 2 minutes
export const MAX_ERROR_REPORTS = 3;

export const WRITE_TOOLS = ["edit", "write", "patch", "shell"];
export const READ_TOOLS = ["read", "glob", "grep"];

/**
 * Caminhos (glob patterns) que nenhum agente pode acessar para leitura ou
 * escrita. Se nenhum `denySecretPaths` for fornecido pelo usuário, esses
 * padrões são usados como defaults.
 */
export const DEFAULT_SECRET_PATH_PATTERNS: string[] = [
  "~/.ssh/**",
  "~/.config/opencode/secrets/**",
  "~/.aws/**",
  "*.env",
  "*.env.*",
  "*.env.local",
  "*.pem",
  "*.key",
  "*.key.*",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "*.crt",
  "*.p12",
  "*.pfx",
];

/**
 * Padrões regex de conteúdo proibido (secrets hardcoded). Se nenhum
 * `denySecretContent` for fornecido pelo usuário, esses padrões são usados
 * como defaults.
 */
export const DEFAULT_SECRET_CONTENT_PATTERNS: RegExp[] = [
  // AWS Access Key ID
  /AKIA[0-9A-Z]{16}/,
  // AWS Secret Access Key (com contexto de palavra-chave)
  /(?:aws[_ ]?secret[_ ]?access[_ ]?key|aws_secret_key|secret_key)\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}["']?/i,
  // OpenAI API key
  /sk-proj-[a-zA-Z0-9_-]{80,}/,
  /sk-[a-zA-Z0-9]{48}/,
  // Anthropic API key
  /sk-ant-[a-zA-Z0-9\-_]{90,}/,
  // GitHub PAT
  /gh[pousr]_[a-zA-Z0-9_]{36,}/,
  /github_pat_[a-zA-Z0-9]{82}/,
  // Stripe live secret key
  /sk_live_[a-zA-Z0-9]{24,}/,
  // Google API key
  /AIza[0-9A-Za-z\-_]{35}/,
  // Private keys (PEM) - space after each alternative
  /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/,
  // Generic secret assignments (api_key, password, token, etc.)
  /(api[_ ]?key|api[_ ]?secret|secret[_ ]?key|password|passwd|pwd|auth[_ ]?token|access[_ ]?token|private[_ ]?key)\s*[:=]\s*["'][^"']{8,}["']/i,
];

/**
 * Resolve os scopes finais a partir dos scopes informados pelo usuário via
 * plugin options. Não há defaults com diretórios hardcoded: o usuário deve
 * configurar os scopes que deseja para cada agente.
 */
export function resolveStackScopes(
  userScopes: Record<string, { dir: string; exts: string[] }> | undefined,
): Record<string, { dir: string; exts: string[] }> {
  return userScopes ?? {};
}

/**
 * Resolve os padrões de caminho proibido a partir das opções do usuário.
 * Se nenhum for fornecido, usa os defaults.
 */
export function resolveSecretPathPatterns(
  userPatterns: string[] | undefined,
): string[] {
  return userPatterns ?? DEFAULT_SECRET_PATH_PATTERNS;
}

/**
 * Resolve os padrões de conteúdo proibido a partir das opções do usuário.
 * Se nenhum for fornecido, usa os defaults.
 */
export function resolveSecretContentPatterns(
  userPatterns: string[] | undefined,
): RegExp[] {
  if (userPatterns) {
    return userPatterns.map((p) => new RegExp(p));
  }
  return [...DEFAULT_SECRET_CONTENT_PATTERNS];
}

/**
 * Verifica se um caminho corresponde a qualquer padrão proibido de secret.
 * Suporta `**` (qualquer subdiretório) e `*` (qualquer caractere exceto /).
 * Resolve `~` para o diretório home do usuário.
 */
export function matchesSecretPath(target: string, patterns: string[]): boolean {
  const homedir = process.env.HOME || process.env.USERPROFILE || "";
  const normalized = target
    .replace(/\\/g, "/")
    .replace(/^~(\/|$)/, homedir + "$1");
  for (const pattern of patterns) {
    const regex = globToRegex(pattern.replace(/^~(\/|$)/, homedir + "$1"));
    if (regex.test(normalized)) return true;
  }
  return false;
}

/**
 * Converte um glob pattern simples para RegExp. Suporta `*` e `**`.
 */
export function globToRegex(glob: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < glob.length) {
    if (glob[i] === "*" && glob[i + 1] === "*") {
      // `**` — qualquer coisa incluindo /
      regex += ".*";
      i += 2;
      if (glob[i] === "/") i++;
    } else if (glob[i] === "*") {
      // `*` — qualquer coisa exceto /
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

/**
 * Verifica se um conteúdo de texto contém qualquer padrão proibido de secret.
 */
export function matchesSecretContent(
  content: string,
  patterns: RegExp[],
): { matched: boolean; pattern: string } | null {
  for (const pattern of patterns) {
    if (pattern.test(content)) {
      return { matched: true, pattern: pattern.source };
    }
  }
  return null;
}

export function denialSecretMessage(
  agent: string,
  target: string,
  type: "path" | "content",
): string {
  const kind = type === "path" ? "caminho" : "conteúdo";
  return (
    `blocked by scope-guard: agent "${agent}" is not allowed to access ` +
    `secret ${kind} "${target}". ` +
    `No agent may read or write secrets. Stop and report to the orchestrator.`
  );
}

/**
 * Native policies of the built-in agents, as documented. The host appends the
 * global rules after these, so a global `edit -> allow` silently defeats them.
 * Re-applying here restores the documented behaviour.
 */
export const BUILTIN_POLICIES: Record<string, { action: string; resource: string; effect: "allow" | "ask" | "deny" }[]> = {
  build: [{ action: "question", resource: "*", effect: "allow" }],
  plan: [
    { action: "question", resource: "*", effect: "allow" },
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: "~/.opencode/plan/**", effect: "allow" },
  ],
  explore: [
    { action: "*", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "webfetch", resource: "*", effect: "allow" },
    { action: "websearch", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
  ],
  general: [
    { action: "question", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
  ],
  title: [{ action: "*", resource: "*", effect: "deny" }],
  summary: [{ action: "*", resource: "*", effect: "deny" }],
};

/**
 * Set of tools known to the OpenCode host. Any tool outside this list
 * (e.g., "finish") is invalid and may indicate an execution loop of the
 * subagent. Both dot and underscore spellings are accepted; handlers
 * normalize before lookup.
 */
export const KNOWN_TOOLS = new Set([
  "read", "glob", "grep", "webfetch", "websearch",
  "edit", "write", "patch", "shell", "bash",
  "subagent",
  "delegation.spec", "delegation.report", "delegation.receipt",
  "delegation_spec", "delegation_report", "delegation_receipt",
  "memory.store", "memory.recall", "memory.forget",
  "memory_store", "memory_recall", "memory_forget",
  "memory.checkpoint_save", "memory.checkpoint_list", "memory.checkpoint_restore",
  "memory_checkpoint_save", "memory_checkpoint_list", "memory_checkpoint_restore",
  "opencode.session_move", "opencode.worktree_create", "opencode.worktree_list",
  "opencode_session_move", "opencode_worktree_create", "opencode_worktree_list",
  "opencode.worktree_remove", "opencode.list_mcp_resources",
  "opencode_worktree_remove", "opencode_list_mcp_resources",
  "browser.back", "browser.check", "browser.click", "browser.console",
  "browser.frames", "browser.files.list", "browser.list", "browser.network.list",
  "browser.trace.start", "browser.trace.stop", "browser.cpu.analyze",
  "generate_image",
  "skill",
  "execute",
  "search",
  "question",
  "automation",
]);

/**
 * MCP servers declared in opencode.json expose tools as `<server>_<tool>`.
 * The server names come from ctx.mcp.list(), so any user's MCP works without
 * a hardcoded allowlist.
 */
export function isKnownTool(
  tool: string,
  mcpServers: Iterable<string> = [],
): boolean {
  const normalized = tool.replace(/\./g, "_");
  if (KNOWN_TOOLS.has(normalized)) return true;
  const servers = mcpServers instanceof Set ? mcpServers : new Set(mcpServers);
  const [server, ...rest] = normalized.split("_");
  return rest.join("_").length > 0 && servers.has(server);
}

export interface ToolCallRecord {
  tool: string;
  timestamp: number;
}

export interface Rule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

export function extensionOf(target: string): string {
  const clean = target.split("?")[0].split("#")[0];
  const slash = clean.lastIndexOf("/");
  const name = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

export function normalizePath(target: string): string {
  // Remove leading ./ or / and normalize
  let p = target.replace(/^\.\//, "").replace(/^\/+/, "");
  // Try to extract project-relative path by finding common project markers
  const markers = [".git/", "package.json", "go.mod", "Cargo.toml", "pyproject.toml"];
  for (const marker of markers) {
    const idx = p.indexOf(marker);
    if (idx >= 0) {
      // Find the path segment before the marker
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

export function isInsideScope(target: string, scope: { dir: string; exts: string[] }): boolean {
  const ext = extensionOf(target);
  if (!ext) return false;
  if (!scope.exts.includes(ext)) return false;
  const normalized = target.replace(/\\/g, "/");
  const dir = scope.dir.replace(/\/$/, "");
  // Empty dir means "no directory restriction" — only the extension matters
  if (!dir) return true;
  // Match the directory as a path-segment prefix only. A bare `includes`
  // would falsely allow `plugins/database/x.sql` into the `database/` scope.
  return normalized === dir || normalized.startsWith(`${dir}/`);
}

/**
 * Extract file-write targets from a shell command's redirections (`>`,
 * `>>`, `>|`) and `tee` calls. Used so `shell` is not a blind spot in the
 * write-scope check.
 */
export function extractWriteTargetsFromShell(command: string): string[] {
  const targets: string[] = [];
  const redir = /(?:>>|>\|?)\s*(?:["']([^"']+)["']|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = redir.exec(command)) !== null) {
    targets.push(m[1] ?? m[2]);
  }
  const tee = /tee\s+(?:["']([^"']+)["']|(\S+))/g;
  while ((m = tee.exec(command)) !== null) {
    targets.push(m[1] ?? m[2]);
  }
  return targets;
}

/**
 * Resolve a target path to a project-relative form so absolute paths
 * (e.g. /home/user/proj/core/main.go) are matched against stackScopes
 * which use project-relative prefixes. No absolute or hardcoded directory
 * is introduced: resolution is always against the runtime working directory.
 */
export function resolveTargetPath(target: string): string {
  let p = target.replace(/\\/g, "/");
  if (path.isAbsolute(p)) {
    p = path.relative(process.cwd(), p).replace(/\\/g, "/");
  }
  return p;
}

export function denialMessage(
  agent: string,
  scope: { dir: string; exts: string[] },
  target: string,
): string {
  return (
    `blocked by scope-guard: agent "${agent}" may only modify files under "${scope.dir}" ` +
    `with extensions ${scope.exts.join(", ")}, but the target was "${target}". ` +
    `Delegate to the agent that owns this stack, or report the need to the orchestrator.`
  );
}

export type { ToolCallRecord, Rule, PluginOptions };
