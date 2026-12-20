/* ------------------------------------------------------------------ */
/* Execution logic for the memory-store tools                         */
/* ------------------------------------------------------------------ */

import { Database } from "bun:sqlite";
import {
  buildMatchQuery,
  hashValue,
  rowToFact,
  type CheckpointRow,
  type MemoryRow,
} from "./core.ts";

export interface StoreInput {
  key?: string;
  value: string;
  // Quando `key` não é informada, compõe-se a chave a partir de domain:subject:detail
  // (convenção do AGENTS.md). `detail` é obrigatório quando `domain` é usado.
  domain?: string;
  subject?: string;
  detail?: string;
  namespace?: string;
  tags?: string[];
  confidence?: number;
  overwrite?: boolean;
  ttlSeconds?: number;
}

export interface RecallInput {
  query?: string;
  namespace?: string;
  limit?: number;
}

export interface ForgetInput {
  key: string;
  namespace?: string;
}

export interface CheckpointSaveInput {
  name: string;
  summary?: string;
  payload: Record<string, unknown>;
}

export interface CheckpointListInput {
  limit?: number;
}

export interface CheckpointRestoreInput {
  name: string;
}

export class MemoryHandlers {
  constructor(private db: Database, private ftsEnabled: boolean) {}

  /* ---------------------------------------------------------- store */
  async store(input: StoreInput): Promise<{ content: string }> {
    // Resolve a chave: usa `key` quando informada, senão compõe domain:subject:detail.
    let key = input.key;
    if (!key) {
      if (!input.domain) {
        return {
          content:
            "error: informe 'key' ou 'domain' (com 'detail') para armazenar a memória.",
        };
      }
      if (!input.detail) {
        return {
          content:
            "error: 'detail' é obrigatório quando se usa 'domain' para compor a chave.",
        };
      }
      key = `${input.domain}:${input.subject ?? "global"}:${input.detail}`;
    }

    const namespace = input.namespace ?? "global";
    const hash = await hashValue(input.value);
    const now = Math.floor(Date.now() / 1000);
    const expires_at =
      input.ttlSeconds !== undefined && input.ttlSeconds > 0
        ? now + input.ttlSeconds
        : null;

    const existing = this.db
      .query(
        "SELECT * FROM memories WHERE namespace = ? AND key = ?",
      )
      .get(namespace, key) as MemoryRow | null;

    if (existing) {
      if (existing.content_hash === hash) {
        return {
          content: `unchanged: ${namespace}/${key} already holds this exact value.`,
        };
      }
      if (input.overwrite !== true) {
        return {
          content: [
            `conflict: ${namespace}/${key} already exists with a different value.`,
            "",
            `existing: ${existing.value}`,
            `proposed: ${input.value}`,
            "",
            "Re-issue with overwrite=true to replace it deliberately, or choose a different key.",
          ].join("\n"),
        };
      }
    }

    if (existing) {
      this.db
        .query(
          `UPDATE memories
              SET value = ?, tags = ?, confidence = ?, content_hash = ?, updated_at = unixepoch(), expires_at = ?
            WHERE namespace = ? AND key = ?`,
        )
        .run(
          input.value,
          JSON.stringify(input.tags ?? []),
          input.confidence ?? existing.confidence,
          hash,
          expires_at,
          namespace,
          key,
        );

      this.db
        .query(
          `INSERT INTO memory_conflicts (namespace, key, existing_value, proposed_value, resolution)
           VALUES (?, ?, ?, ?, 'replaced')`,
        )
        .run(namespace, key, existing.value, input.value);

      if (this.ftsEnabled) {
        this.db.query("DELETE FROM memories_fts WHERE rowid = ?").run(existing.id);
        this.db
          .query(
            "INSERT INTO memories_fts(rowid, key, value) VALUES (?, ?, ?)",
          )
          .run(existing.id, key, input.value);
      }

      return {
        content: `replaced: ${namespace}/${key} (previous value archived in memory_conflicts).`,
      };
    }

    this.db
      .query(
        `INSERT INTO memories (key, value, namespace, tags, confidence, source, content_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, 'agent', ?, ?)`,
      )
      .run(
        key,
        input.value,
        namespace,
        JSON.stringify(input.tags ?? []),
        input.confidence ?? 1.0,
        hash,
        expires_at,
      );

    if (this.ftsEnabled) {
      const inserted = this.db
        .query(
          "SELECT id, key, value FROM memories WHERE namespace = ? AND key = ?",
        )
        .get(namespace, key) as MemoryRow;
      this.db
        .query(
          "INSERT INTO memories_fts(rowid, key, value) VALUES (?, ?, ?)",
        )
        .run(inserted.id, inserted.key, inserted.value);
    }

    return { content: `stored: ${namespace}/${key}` };
  }

  /* ---------------------------------------------------------- recall */
  async recall(input: RecallInput): Promise<{ content: string }> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 200);
    const now = Math.floor(Date.now() / 1000);

    // Over-fetch only when a reranker is armed, and only for free-text paths.
    const rerankArmed = process.env.MEMORY_RERANK_JEV === "1";
    const fetchLimit = rerankArmed ? Math.min(limit * 3, 60) : limit;

    const ttlFilter = "AND (expires_at IS NULL OR expires_at > ?)";
    const ttlParam = now;

    let rows: MemoryRow[];

    if (input.query && this.ftsEnabled) {
      const match = buildMatchQuery(input.query);
      if (match) {
        const sql =
          "SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.rowid WHERE memories_fts MATCH ? " +
          (input.namespace ? "AND m.namespace = ? " : "") +
          ttlFilter +
          " ORDER BY m.updated_at DESC LIMIT ?";
        rows = (
          input.namespace
            ? this.db.query(sql).all(match, input.namespace, ttlParam, fetchLimit)
            : this.db.query(sql).all(match, ttlParam, fetchLimit)
        ) as MemoryRow[];
      } else {
        rows = [];
      }
    } else if (input.query) {
      const like = `%${input.query}%`;
      const sql =
        "SELECT * FROM memories WHERE (key LIKE ? OR value LIKE ?) " +
        (input.namespace ? "AND namespace = ? " : "") +
        ttlFilter +
        " ORDER BY updated_at DESC LIMIT ?";
      rows = (
        input.namespace
          ? this.db
              .query(sql)
              .all(like, like, input.namespace, ttlParam, fetchLimit)
          : this.db.query(sql).all(like, like, ttlParam, fetchLimit)
      ) as MemoryRow[];
    } else if (input.namespace) {
      rows = this.db
        .query(
          `SELECT * FROM memories WHERE namespace = ? ${ttlFilter} ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(input.namespace, ttlParam, limit) as MemoryRow[];
    } else {
      rows = this.db
        .query(
          `SELECT * FROM memories WHERE ${ttlFilter.slice(4)} ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(ttlParam, limit) as MemoryRow[];
    }

    if (rows.length === 0) return { content: "No matching memories." };

    // Rerank is opt-in and opt-out; it can only reorder and never truncate.
    if (rerankArmed && input.query) {
      try {
        const { rerankCandidates } = await import("../lib/jev-client.ts");
        rows = await rerankCandidates(
          input.query,
          rows.map((r) => ({ key: r.key, value: r.value })),
          { limit },
        );
      } catch {
        /* Jev unavailable — keep FTS5 order */
      }
    }

    const lines = rows.map((row) => {
      const fact = rowToFact(row);
      return `- [${fact.namespace}] ${fact.key}\n  ${fact.value}\n  tags: ${fact.tags.join(", ") || "-"} | confidence: ${fact.confidence} | updated: ${fact.updated_at}`;
    });

    return {
      content: `${rows.length} memor${rows.length === 1 ? "y" : "ies"}:\n\n${lines.join("\n")}`,
    };
  }

  /* ---------------------------------------------------------- forget */
  async forget(input: ForgetInput): Promise<{ content: string }> {
    const namespace = input.namespace ?? "global";

    const existing = this.db
      .query("SELECT * FROM memories WHERE namespace = ? AND key = ?")
      .get(namespace, input.key) as MemoryRow | null;

    if (!existing) return { content: `not found: ${namespace}/${input.key}` };

    if (this.ftsEnabled) {
      this.db.query("DELETE FROM memories_fts WHERE rowid = ?").run(existing.id);
    }

    this.db.query("DELETE FROM memories WHERE namespace = ? AND key = ?").run(namespace, input.key);
    return { content: `deleted: ${namespace}/${input.key}` };
  }

  /* --------------------------------------------------- checkpoint_save */
  async checkpointSave(input: CheckpointSaveInput): Promise<{ content: string }> {
    const serialized = JSON.stringify(input.payload);

    this.db
      .query(
        `INSERT INTO checkpoints (name, summary, payload, working_dir)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           summary = excluded.summary,
           payload = excluded.payload,
           working_dir = excluded.working_dir,
           created_at = unixepoch()`,
      )
      .run(input.name, input.summary ?? "", serialized, null);

    return { content: `checkpoint saved: ${input.name}` };
  }

  /* ----------------------------------------------------- checkpoint_list */
  async checkpointList(input: CheckpointListInput): Promise<{ content: string }> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 200);
    const rows = this.db
      .query("SELECT * FROM checkpoints ORDER BY created_at DESC LIMIT ?")
      .all(limit) as CheckpointRow[];

    if (rows.length === 0) return { content: "No checkpoints stored." };

    const lines = rows.map(
      (row) =>
        `- ${row.name} (${new Date(row.created_at * 1000).toISOString().slice(0, 19)}Z) ${row.summary || "(no summary)"}`,
    );
    return {
      content: `${rows.length} checkpoint${rows.length === 1 ? "" : "s"}:\n\n${lines.join("\n")}`,
    };
  }

  /* ------------------------------------------------- checkpoint_restore */
  async checkpointRestore(input: CheckpointRestoreInput): Promise<{
    content: string;
    payload?: Record<string, unknown>;
  }> {
    const row = this.db
      .query("SELECT * FROM checkpoints WHERE name = ?")
      .get(input.name) as CheckpointRow | null;

    if (!row) return { content: `checkpoint not found: ${input.name}` };

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      return {
        content: `checkpoint: ${row.name}\nsummary: ${row.summary || "-"}\ncreated: ${new Date(row.created_at * 1000).toISOString()}\nworking_dir: ${row.working_dir ?? "-"}\n\npayload:\n${row.payload}`,
      };
    }

    return {
      content: `checkpoint: ${row.name}\nsummary: ${row.summary || "-"}\ncreated: ${new Date(row.created_at * 1000).toISOString()}\nworking_dir: ${row.working_dir ?? "-"}`,
      payload,
    };
  }
}
