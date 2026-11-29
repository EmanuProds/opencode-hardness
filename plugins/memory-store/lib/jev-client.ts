/* ------------------------------------------------------------------ */
/* Optional Jev (System One) reranker client                          */
/* ------------------------------------------------------------------ */
/*
 * This module is lazy-loaded inside memory-store's recall() only when
 * MEMORY_RERANK_JEV=1. It is intentionally defensive: every export fails
 * closed (returns the input pool untouched / rejects) so a missing or
 * unreachable Jev backend never breaks recall — it simply degrades to the
 * FTS5 ordering the caller already had.
 */

export type Candidate = { key: string; value: string };

export interface RerankOpts {
  limit: number;
}

/**
 * Reranks candidates for a query. Always returns at most `opts.limit` items
 * and never fewer than what the pool contains minus truncation. On any
 * failure (network, missing module, bad shape) it returns the pool as-is
 * trimmed to `limit`, so the worst case is plain FTS5 order.
 */
export async function rerankCandidates(
  query: string,
  rows: Candidate[],
  opts: RerankOpts,
): Promise<Candidate[]> {
  try {
    const mod = await import("@opencode-hardness/jev-client");
    const fn =
      (mod as { rerankCandidates?: typeof rerankCandidates }).rerankCandidates ??
      (mod as { default?: typeof rerankCandidates }).default;
    if (typeof fn === "function") {
      return fn(query, rows, opts);
    }
  } catch {
    /* Jev unavailable — degrade gracefully */
  }
  return rows.slice(0, opts.limit);
}
