import { mkdirSync } from "fs";
import { Database } from "bun:sqlite";
import { Plugin } from "@opencode/plugin";
import { MemoryHandlers } from "./modules/handlers.ts";
import {
  buildMatchQuery,
  DB_PATH,
  FTS_SHAPE,
  MEMORY_DB_DIR,
  NAMESPACE,
  resolveOptions,
  type PluginOptions,
} from "./modules/core.ts";

export type { PluginOptions } from "./modules/core.ts";

/**
 * Re-exported pure helper so unit tests can import it from ./main.ts
 * without pulling the full bun:sqlite-backed plugin instance.
 */
export { buildMatchQuery };

let db: Database | null = null;
let ftsEnabled = false;

function cleanupExpiredMemories(database: Database): void {
  try {
    const now = Math.floor(Date.now() / 1000);
    const result = database
      .query("DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at < ?")
      .run(now);
    if (result.changes > 0) {
      console.log(`[memory-store] Cleaned up ${result.changes} expired memory entries`);
    }
  } catch {
    // Best effort; ignore errors
  }
}

function ftsVersion(candidate: Database): string {
  try {
    const row = candidate.query("SELECT sqlite_version() AS v").get() as
      | { v: string }
      | undefined;
    return row?.v ?? "unknown";
  } catch {
    return "unknown";
  }
}

function isFts5Available(candidate: Database): boolean {
  try {
    candidate.run("SAVEPOINT fts5_probe");
    candidate.run("CREATE VIRTUAL TABLE _fts5_probe USING fts5(x)");
    candidate.run("DROP TABLE _fts5_probe");
    candidate.run("RELEASE fts5_probe");
    return true;
  } catch {
    try {
      candidate.run("ROLLBACK TO fts5_probe");
      candidate.run("RELEASE fts5_probe");
    } catch {
      /* probe cleanup is best-effort only */
    }
    return false;
  }
}

function initialize(resolvedDbPath: string, wantFts: boolean): Database {
  if (db) return db;

  mkdirSync(MEMORY_DB_DIR, { recursive: true });
  const database = new Database(resolvedDbPath, { create: true });

  database.run("PRAGMA journal_mode = WAL");
  database.run("PRAGMA foreign_keys = ON");

  // Clean up expired memories on initialization
  cleanupExpiredMemories(database);
}

  database.run(`
    CREATE TABLE IF NOT EXISTS memories (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      key          TEXT    NOT NULL,
      value        TEXT    NOT NULL,
      namespace    TEXT    NOT NULL DEFAULT 'global',
      tags         TEXT    NOT NULL DEFAULT '[]',
      confidence   REAL    NOT NULL DEFAULT 1.0
                           CHECK (confidence >= 0.0 AND confidence <= 1.0),
      source       TEXT    NOT NULL DEFAULT 'agent',
      content_hash TEXT    NOT NULL,
      created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at   INTEGER NOT NULL DEFAULT (unixepoch()),
      expires_at   INTEGER
    )
  `);

  // Migration: add expires_at to databases created before the TTL feature.
  try {
    const cols = database
      .query("PRAGMA table_info(memories)")
      .all() as { name: string }[];
    const hasExpires = cols.some((c) => c.name === "expires_at");
    if (!hasExpires) {
      database.run("ALTER TABLE memories ADD COLUMN expires_at INTEGER");
    }
  } catch {
    /* column already exists or schema is read-only; safe to ignore */
  }

  database.run(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_key_ns ON memories(namespace, key)",
  );
  database.run(
    "CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at DESC)",
  );
  database.run(
    "CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories(expires_at) WHERE expires_at IS NOT NULL",
  );

  database.run(`
    CREATE TABLE IF NOT EXISTS checkpoints (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL UNIQUE,
      summary     TEXT    NOT NULL DEFAULT '',
      payload     TEXT    NOT NULL,
      working_dir TEXT,
      created_at  INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  database.run(
    "CREATE INDEX IF NOT EXISTS idx_checkpoints_created ON checkpoints(created_at DESC)",
  );

  database.run(`
    CREATE TABLE IF NOT EXISTS memory_conflicts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      namespace      TEXT    NOT NULL,
      key            TEXT    NOT NULL,
      existing_value TEXT    NOT NULL,
      proposed_value TEXT    NOT NULL,
      resolution     TEXT    NOT NULL,
      resolved_at    INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);

  database.run(`
    CREATE TABLE IF NOT EXISTS memory_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  ftsEnabled = wantFts && isFts5Available(database);
  if (ftsEnabled) {
    // Plain (non-contentless) FTS5 with manual sync. A contentless table
    // (content='') silently ignores the 'delete' command on this SQLite build,
    // which would leave orphan rows in the index forever. Plain FTS5 makes
    // removal explicit and verifiable.
    database.run(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        key, value
      )
    `);

    // The shape (indexed columns + tokenizer) + SQLite version is the only
    // trigger for reindexing. A row-count check cannot express "the index is
    // a different shape than the query code expects", which is the dangerous
    // silent failure (index exists but returns nothing).
    const shapeAtual = `${FTS_SHAPE}:${ftsVersion(database)}`;

    const gravada = database
      .query("SELECT value FROM memory_meta WHERE key = 'fts_shape'")
      .get() as { value: string } | undefined;

    if (gravada?.value !== shapeAtual) {
      database.run("DELETE FROM memories_fts");
      database.run(
        "INSERT INTO memories_fts(rowid, key, value) SELECT id, key, value FROM memories",
      );
      database
        .query(
          "INSERT OR REPLACE INTO memory_meta(key, value) VALUES ('fts_shape', ?)",
        )
        .run(shapeAtual);
    }
  }

  db = database;
  return database;
}

export default Plugin.define({
  id: "memory-store",
  async setup(ctx) {
    const options = resolveOptions(ctx.options) as PluginOptions;
    const resolvedDbPath = options.dbPath ?? DB_PATH;
    const wantFts = options.ftsEnabled !== false; // default: on if available
    const database = initialize(resolvedDbPath, wantFts);

    const handlers = new MemoryHandlers(database, ftsEnabled);

    const registration = await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description: "Persistent memory and session checkpoints backed by SQLite",
      });

      // ---------------------------------------------------------------- cleanup
      editor.add({
        name: "cleanup",
        description: "Remove all expired memory entries (expires_at < now). Returns the number of deleted entries.",
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async () => {
          const now = Math.floor(Date.now() / 1000);
          const result = database.run(
            "DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at < ?",
            now
          );
          return { content: `cleaned up ${result.changes} expired memory entries` };
        },
      });

      // ---------------------------------------------------------------- store
      editor.add({
        name: "store",
        description:
          "Store a durable fact. Refuses to overwrite a divergent existing value unless overwrite=true is passed, so recorded decisions are never silently clobbered.",
        input: {
          type: "object",
          properties: {
            key: {
              type: "string",
              description:
                "Stable identifier, e.g. 'pons-platform:auth:strategy'",
            },
            value: { type: "string", description: "The fact itself" },
            namespace: {
              type: "string",
              description: "Grouping scope. Default 'global'.",
            },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Optional labels",
            },
            confidence: {
              type: "number",
              description: "0.0 to 1.0",
              minimum: 0,
              maximum: 1,
            },
            overwrite: {
              type: "boolean",
              description:
                "Required to replace an existing fact whose value differs.",
            },
            ttlSeconds: {
              type: "integer",
              description:
                "Seconds after which the fact expires. Omit for no expiry.",
              minimum: 1,
            },
          },
          required: ["key", "value"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.store(input as Parameters<MemoryHandlers["store"]>[0]);
        },
      });

      // ---------------------------------------------------------------- recall
      editor.add({
        name: "recall",
        description:
          "Retrieve durable facts by free-text query (FTS5), namespace, or both. Expired facts (ttlSeconds) are excluded. Optional Jev reranking via MEMORY_RERANK_JEV=1.",
        input: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Free-text search across key and value",
            },
            namespace: {
              type: "string",
              description: "Restrict to one namespace",
            },
            limit: { type: "integer", description: "Max results, default 20" },
          },
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.recall(input as Parameters<MemoryHandlers["recall"]>[0]);
        },
      });

      // ---------------------------------------------------------------- forget
      editor.add({
        name: "forget",
        description: "Delete a stored fact by key and namespace.",
        input: {
          type: "object",
          properties: {
            key: { type: "string" },
            namespace: { type: "string" },
          },
          required: ["key"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.forget(input as Parameters<MemoryHandlers["forget"]>[0]);
        },
      });

      // ------------------------------------------------------- checkpoint_save
      editor.add({
        name: "checkpoint_save",
        description:
          "Persist a session checkpoint. The payload is stored verbatim as JSON so nothing is lost even if the table gains new columns later.",
        input: {
          type: "object",
          properties: {
            name: { type: "string", description: "Unique checkpoint name" },
            summary: { type: "string", description: "One-line description" },
            payload: { type: "object", description: "Full checkpoint state" },
          },
          required: ["name", "payload"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.checkpointSave(input as Parameters<MemoryHandlers["checkpointSave"]>[0]);
        },
      });

      // ------------------------------------------------------- checkpoint_list
      editor.add({
        name: "checkpoint_list",
        description: "List stored checkpoints, newest first.",
        input: {
          type: "object",
          properties: { limit: { type: "integer" } },
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.checkpointList(input as Parameters<MemoryHandlers["checkpointList"]>[0]);
        },
      });

      // ----------------------------------------------------- checkpoint_restore
      editor.add({
        name: "checkpoint_restore",
        description:
          "Retrieve the full payload of a stored checkpoint by name. Returns the parsed JSON payload when possible.",
        input: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
          additionalProperties: false,
        },
        options: { namespace: NAMESPACE, codemode: true },
        execute: async (input) => {
          return handlers.checkpointRestore(input as Parameters<MemoryHandlers["checkpointRestore"]>[0]);
        },
      });
    });

    return () => {
      registration.dispose();
      db?.close();
      db = null;
      ftsEnabled = false;
    };
  },
});
