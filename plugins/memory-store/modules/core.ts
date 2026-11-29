/* ------------------------------------------------------------------ */
/* Core types, constants and pure helpers                             */
/* ------------------------------------------------------------------ */

import { homedir } from "os";
import { join } from "path";

export const NAMESPACE = "memory";
export const DB_PATH = join(homedir(), ".config", "opencode", "memory", "memory.db");
export const FTS_SHAPE = "key,value|unicode61";

export const MEMORY_DB_DIR = join(homedir(), ".config", "opencode", "memory");

export function memoryDbDir(): string {
  return MEMORY_DB_DIR;
}

export interface PluginOptions {
  dbPath?: string;
  ftsEnabled?: boolean;
  ttlSeconds?: number;
}

export function resolveOptions(options: unknown): PluginOptions {
  const globalOptions = (options as PluginOptions) ?? {};
  return {
    dbPath: globalOptions.dbPath,
    ftsEnabled: globalOptions.ftsEnabled,
    ttlSeconds: globalOptions.ttlSeconds,
  };
}

export type MemoryRow = {
  id: number;
  key: string;
  value: string;
  namespace: string;
  tags: string;
  confidence: number;
  source: string;
  content_hash: string;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
};

export type CheckpointRow = {
  id: number;
  name: string;
  summary: string;
  payload: string;
  working_dir: string | null;
  created_at: number;
};

export function buildMatchQuery(input: string): string {
  const terms = input
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .map((t) => `"${t.replace(/"/g, '""')}"`);

  if (terms.length === 0) return "";

  // Only the final term is prefix-matched. Joining all-but-last with " AND "
  // and then always appending " AND <last>*" emitted a leading " AND " for a
  // single-term query, which FTS5 rejects as a malformed expression.
  const ultimos = terms.slice(0, -1);
  const prefix = ultimos.length > 0 ? `${ultimos.join(" AND ")} AND ` : "";
  return `${prefix}${terms[terms.length - 1]}*`;
}

export async function hashValue(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function rowToFact(row: MemoryRow) {
  return {
    key: row.key,
    value: row.value,
    namespace: row.namespace,
    tags: JSON.parse(row.tags) as string[],
    confidence: row.confidence,
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
    expires_at: row.expires_at,
  };
}
