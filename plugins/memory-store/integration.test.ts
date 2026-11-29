/* ------------------------------------------------------------------ */
/* Integration tests for memory-store: store/recall/forget/checkpoint */
/* ------------------------------------------------------------------ */

import { describe, it } from "node:test";
import assert from "node:assert";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { hashValue } from "./modules/core.ts";
import { MemoryHandlers } from "./modules/handlers.ts";

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "memstore-int-"));
  const dbPath = join(dir, "memory.db");
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  return { db, dir, dbPath };
}

function exec(db: Database, sql: string, params?: unknown[]) {
  return db.query(sql).run(...(params ?? []));
}

async function setupSchema(db: Database) {
  exec(db, `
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
    )`);
  exec(db, "CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_key_ns ON memories(namespace, key)");
  exec(db, "CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at DESC)");
  exec(db, "CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories(expires_at) WHERE expires_at IS NOT NULL");

  exec(db, `
    CREATE TABLE IF NOT EXISTS checkpoints (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL UNIQUE,
      summary     TEXT    NOT NULL DEFAULT '',
      payload     TEXT    NOT NULL,
      working_dir TEXT,
      created_at  INTEGER NOT NULL DEFAULT (unixepoch())
    )`);
  exec(db, "CREATE INDEX IF NOT EXISTS idx_checkpoints_created ON checkpoints(created_at DESC)");

  exec(db, `
    CREATE TABLE IF NOT EXISTS memory_conflicts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      namespace      TEXT    NOT NULL,
      key            TEXT    NOT NULL,
      existing_value TEXT    NOT NULL,
      proposed_value TEXT    NOT NULL,
      resolution     TEXT    NOT NULL,
      resolved_at    INTEGER NOT NULL DEFAULT (unixepoch())
    )`);

  exec(db, `
    CREATE TABLE IF NOT EXISTS memory_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
}

describe("memory-store integration", () => {
  describe("store", () => {
    it("stores a new fact", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        const result = await handlers.store({ key: "auth:strategy", value: "oidc", namespace: "global" });
        assert.strictEqual(result.content, "stored: global/auth:strategy");

        const row = db.query("SELECT * FROM memories WHERE namespace = ? AND key = ?").get("global", "auth:strategy");
        assert.ok(row);
        assert.strictEqual((row as { value: string }).value, "oidc");
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("is idempotent for identical values", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        const h = await hashValue("oidc");
        exec(db, `INSERT INTO memories (key, value, namespace, tags, confidence, source, content_hash)
         VALUES (?, ?, ?, ?, ?, 'agent', ?)`,
          ["auth:strategy", "oidc", "global", JSON.stringify([]), 1.0, h]);
        const r1 = await handlers.store({ key: "auth:strategy", value: "oidc" });
        assert.strictEqual(r1.content, "unchanged: global/auth:strategy already holds this exact value.");
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects conflict without overwrite", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        const h = await hashValue("oidc");
        exec(db, `INSERT INTO memories (key, value, namespace, tags, confidence, source, content_hash)
         VALUES (?, ?, ?, ?, ?, 'agent', ?)`,
          ["auth:strategy", "oidc", "global", JSON.stringify([]), 1.0, h]);
        const r = await handlers.store({ key: "auth:strategy", value: "saml" });
        assert.ok(r.content.includes("conflict:"));
        assert.ok(r.content.includes("existing: oidc"));
        assert.ok(r.content.includes("proposed: saml"));
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("replaces value with overwrite=true", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        const h = await hashValue("oidc");
        exec(db, `INSERT INTO memories (key, value, namespace, tags, confidence, source, content_hash)
         VALUES (?, ?, ?, ?, ?, 'agent', ?)`,
          ["auth:strategy", "oidc", "global", JSON.stringify([]), 1.0, h]);
        const r = await handlers.store({ key: "auth:strategy", value: "saml", overwrite: true });
        assert.strictEqual(r.content, "replaced: global/auth:strategy (previous value archived in memory_conflicts).");

        const row = db.query("SELECT * FROM memories WHERE namespace = ? AND key = ?").get("global", "auth:strategy");
        assert.strictEqual((row as { value: string }).value, "saml");

        const conflicts = db.query("SELECT * FROM memory_conflicts").all() as { resolution: string }[];
        assert.strictEqual(conflicts.length, 1);
        assert.strictEqual(conflicts[0].resolution, "replaced");
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("excludes expired facts from recall", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);

        // Insert a fact that already expired (expires_at in the past)
        const now = Math.floor(Date.now() / 1000);
        exec(db, `INSERT INTO memories (key, value, namespace, tags, confidence, source, content_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, 'agent', ?, ?)`,
          ["expired-key", "expired-value", "global", JSON.stringify([]), 1.0, await hashValue("expired-value"), now - 100]);

        // Insert a fact without expiry
        await handlers.store({ key: "perm", value: "forever" });

        const recalled = await handlers.recall({ query: "expired" });
        assert.strictEqual(recalled.content, "No matching memories.");

        const all = await handlers.recall({});
        assert.ok(all.content.includes("perm"));
        assert.ok(!all.content.includes("expired-key"));
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("recall", () => {
    it("recalls by free-text query", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        await handlers.store({ key: "auth:strategy", value: "openid connect" });
        await handlers.store({ key: "db:host", value: "postgres" });

        const byQuery = await handlers.recall({ query: "openid" });
        assert.ok(byQuery.content.includes("auth:strategy"));
        assert.ok(!byQuery.content.includes("db:host"));

        const all = await handlers.recall({});
        assert.ok(all.content.includes("auth:strategy"));
        assert.ok(all.content.includes("db:host"));
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("recalls by namespace", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        await handlers.store({ key: "k1", value: "v1", namespace: "ns-a" });
        await handlers.store({ key: "k2", value: "v2", namespace: "ns-b" });

        const nsA = await handlers.recall({ namespace: "ns-a" });
        assert.ok(nsA.content.includes("k1"));
        assert.ok(!nsA.content.includes("k2"));

        const nsB = await handlers.recall({ namespace: "ns-b" });
        assert.ok(nsB.content.includes("k2"));
        assert.ok(!nsB.content.includes("k1"));
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("respects limit", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        for (let i = 0; i < 5; i++) {
          await handlers.store({ key: `k${i}`, value: `v${i}` });
        }
        const limited = await handlers.recall({ limit: 2 });
        const lines = (limited.content as string).split("\n").filter((l) => l.startsWith("- ["));
        assert.strictEqual(lines.length, 2);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("forget", () => {
    it("deletes an existing fact", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        await handlers.store({ key: "rm", value: "bye" });
        const r = await handlers.forget({ key: "rm" });
        assert.strictEqual(r.content, "deleted: global/rm");

        const gone = db.query("SELECT * FROM memories WHERE namespace = ? AND key = ?").get("global", "rm");
        assert.strictEqual(gone, null);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("returns not found for missing key", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        const r = await handlers.forget({ key: "nope" });
        assert.strictEqual(r.content, "not found: global/nope");
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("checkpoints", () => {
    it("save/list/restore roundtrip", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);

        const saved = await handlers.checkpointSave({ name: "cp-1", summary: "resumo", payload: { step: 1, ok: true } });
        assert.strictEqual(saved.content, "checkpoint saved: cp-1");

        const listed = await handlers.checkpointList({});
        assert.ok(listed.content.includes("cp-1"));
        assert.ok(listed.content.includes("resumo"));

        const restored = await handlers.checkpointRestore({ name: "cp-1" });
        assert.ok(restored.payload);
        assert.strictEqual((restored.payload as { step: number }).step, 1);
        assert.strictEqual((restored.payload as { ok: boolean }).ok, true);
        assert.ok(restored.content.includes("cp-1"));

        const missing = await handlers.checkpointRestore({ name: "nao-existe" });
        assert.ok(missing.content.includes("not found"));
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("overwrites existing checkpoint with same name", async () => {
      const { db, dir } = freshDb();
      try {
        await setupSchema(db);
        const handlers = new MemoryHandlers(db, false);
        await handlers.checkpointSave({ name: "cp-x", summary: "v1", payload: { v: 1 } });
        await handlers.checkpointSave({ name: "cp-x", summary: "v2", payload: { v: 2 } });

        const listed = await handlers.checkpointList({});
        const count = (listed.content.match(/cp-x/g) ?? []).length;
        assert.strictEqual(count, 1, "should not duplicate checkpoint name");

        const restored = await handlers.checkpointRestore({ name: "cp-x" });
        assert.strictEqual((restored.payload as { v: number }).v, 2);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
