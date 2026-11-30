import { describe, it } from "node:test";
import assert from "node:assert";
import {
  targetOf,
  missingRequiredIdentifiers,
  validateCriteria,
  validateAllowedFiles,
  validateGateCommand,
  isSpecExpired,
  isOrchestrationAgent,
  isDelegationEnabled,
  specKey,
  reviewRequiredKey,
  reviewPendingKey,
} from "./main.ts";
import { handleReceiptValidation, handleShapeCheck, handleMandatoryReview, handleReviewTrigger } from "./modules/handlers.ts";

// --- Mock context helper (inlined from removed test-helpers.ts) ---
function createMockContext(overrides: {
  sessions?: Record<string, { agent: string; parentID?: string }>;
  storage?: Map<string, unknown>;
} = {}) {
  const sessions = overrides.sessions ?? { child: { agent: "code", parentID: "parent" } };
  const storage = new Map<string, unknown>();
  if (overrides.storage) {
    for (const [k, v] of overrides.storage) storage.set(k, v);
  }
  const logs: Array<{ level: string; message: string }> = [];
  return {
    sessions,
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => storage.set(key, value),
      delete: async (key: string) => storage.delete(key),
    },
    session: {
      log: async (entry: { level: string; message: string }) => logs.push(entry),
      get: async (opts: { sessionID: string }) => sessions[opts.sessionID] ?? null,
    },
    _logs: logs,
  };
}
// -------------------------------------------------------------------

describe("targetOf", () => {
  it("extracts filePath", () => {
    assert.strictEqual(targetOf({ filePath: "src/a.ts" }), "src/a.ts");
  });
  it("extracts path", () => {
    assert.strictEqual(targetOf({ path: "src/b.ts" }), "src/b.ts");
  });
  it("extracts file", () => {
    assert.strictEqual(targetOf({ file: "src/c.ts" }), "src/c.ts");
  });
  it("returns undefined for non-objects", () => {
    assert.strictEqual(targetOf(null), undefined);
    assert.strictEqual(targetOf("string"), undefined);
    assert.strictEqual(targetOf({}), undefined);
  });
});

describe("missingRequiredIdentifiers", () => {
  it("returns empty when all identifiers are present", () => {
    assert.deepStrictEqual(
      missingRequiredIdentifiers("export const Foo = 1; class Bar {}", [
        "Foo",
        "Bar",
      ]),
      []
    );
  });
  it("returns missing identifiers", () => {
    assert.deepStrictEqual(
      missingRequiredIdentifiers("export const Foo = 1;", ["Foo", "Bar"]),
      ["Bar"]
    );
  });
  it("returns empty for empty required", () => {
    assert.deepStrictEqual(missingRequiredIdentifiers("anything", []), []);
  });
});

describe("validateCriteria", () => {
  it("accepts valid criteria", () => {
    assert.strictEqual(
      validateCriteria([
        { criterion: "x", verdict: "PASS", evidence: "file.ts:1" },
      ]),
      true
    );
  });
  it("rejects empty array", () => {
    assert.strictEqual(validateCriteria([]), false);
  });
  it("rejects non-array", () => {
    assert.strictEqual(validateCriteria(null), false);
    assert.strictEqual(validateCriteria(undefined), false);
    assert.strictEqual(validateCriteria("string"), false);
  });
  it("rejects entry missing criterion", () => {
    assert.strictEqual(
      validateCriteria([{ verdict: "PASS", evidence: "e" }]),
      false
    );
  });
  it("rejects entry missing verdict", () => {
    assert.strictEqual(
      validateCriteria([{ criterion: "x", evidence: "e" }]),
      false
    );
  });
  it("rejects entry missing evidence", () => {
    assert.strictEqual(
      validateCriteria([{ criterion: "x", verdict: "PASS" }]),
      false
    );
  });
});

describe("validateAllowedFiles", () => {
  it("returns empty when all files are allowed (directory prefix)", () => {
    assert.deepStrictEqual(
      validateAllowedFiles(["src/a.ts", "src/b.ts"], ["src/**"]),
      []
    );
  });
  it("returns unauthorized files", () => {
    assert.deepStrictEqual(
      validateAllowedFiles(["src/a.ts", "etc/passwd"], ["src/**"]),
      ["etc/passwd"]
    );
  });
  it("returns empty when allowedFiles is undefined", () => {
    assert.deepStrictEqual(validateAllowedFiles(["anything"], undefined), []);
  });
  it("returns empty when allowedFiles is empty", () => {
    assert.deepStrictEqual(validateAllowedFiles(["anything"], []), []);
  });
  it("supports glob patterns with wildcards", () => {
    assert.deepStrictEqual(
      validateAllowedFiles(["src/foo.ts", "src/bar.ts", "test/foo.ts"], ["src/*.ts"]),
      ["test/foo.ts"]
    );
  });
});

describe("validateGateCommand", () => {
  it("returns undefined when commands match", () => {
    assert.strictEqual(validateGateCommand("make build", "make build"), undefined);
  });
  it("returns undefined when specGateCommand is undefined", () => {
    assert.strictEqual(validateGateCommand("anything", undefined), undefined);
  });
  it("returns mismatch message when commands differ", () => {
    assert.strictEqual(
      validateGateCommand("make test", "make build"),
      'gateCommand "make test" does not match spec "make build"'
    );
  });
});

describe("isSpecExpired", () => {
  const now = Date.now();
  it("returns false when no ttlMs", () => {
    assert.strictEqual(isSpecExpired({ createdAt: now }), false);
  });
  it("returns false when within ttl", () => {
    assert.strictEqual(
      isSpecExpired({ createdAt: now - 1000, ttlMs: 60_000 }),
      false
    );
  });
  it("returns true when past ttl", () => {
    assert.strictEqual(
      isSpecExpired({ createdAt: now - 100_000, ttlMs: 60_000 }),
      true
    );
  });
});

describe("isOrchestrationAgent", () => {
  it("returns true for orchestrate and its subagents", () => {
    for (const a of ["orchestrate", "code", "database", "contracts", "review"]) {
      assert.strictEqual(isOrchestrationAgent(a), true);
    }
  });
  it("returns false for build and plan", () => {
    assert.strictEqual(isOrchestrationAgent("build"), false);
    assert.strictEqual(isOrchestrationAgent("plan"), false);
  });
  it("returns false for non-strings", () => {
    assert.strictEqual(isOrchestrationAgent(null), false);
    assert.strictEqual(isOrchestrationAgent(undefined), false);
  });
});

describe("isDelegationEnabled", () => {
  it("returns false for build and plan", () => {
    assert.strictEqual(isDelegationEnabled("build"), false);
    assert.strictEqual(isDelegationEnabled("plan"), false);
  });
  it("returns true for orchestration agents", () => {
    assert.strictEqual(isDelegationEnabled("orchestrate"), true);
    assert.strictEqual(isDelegationEnabled("code"), true);
  });
  it("returns true for unknown/undefined (permissive fallback)", () => {
    assert.strictEqual(isDelegationEnabled(undefined), true);
  });
});

// ---------------------------------------------------------------------------
// Handler integration tests using the mock context.
// ---------------------------------------------------------------------------

describe("handleReceiptValidation", () => {
  it("blocks when spec is expired", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      createdAt: Date.now() - 100_000,
      ttlMs: 1000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /expired/);
  });

  it("blocks files not in allowedFiles", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      allowedFiles: ["src/"],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: ["etc/passwd"],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /allowedFiles/);
  });

  it("blocks gateCommand mismatch", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      gateCommand: "make build",
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "make test",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /does not match/);
  });

  it("blocks empty gateOutput", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "   ",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /gateOutput is empty/);
  });

  it("blocks invalid criteria", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /criteria array/);
  });

  it("blocks missing required identifiers (cross-file)", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    const fs = await import("node:fs/promises");
    const tmpFile = "/tmp/opencode/test-delegation/scratchpad.txt";
    await fs.mkdir("/tmp/opencode/test-delegation", { recursive: true });
    await fs.writeFile(tmpFile, "no marker here", "utf8");
    await ctx.storage.set(specKey("child"), {
      required: ["HelloMarker"],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [tmpFile],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /required identifier/);
  });

  it("blocks when review is required for subagent session", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    await ctx.storage.set(reviewRequiredKey("parent", "child"), true);
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await assert.rejects(() => handleReceiptValidation(ctx, event), /review is required/);
  });

  it("passes when everything is valid", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: [],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "code",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    await handleReceiptValidation(ctx, event); // should not throw
  });

  it("is a no-op for build/plan agents", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "build", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("child"), {
      required: ["X"],
      createdAt: Date.now() - 100_000, // expired
      ttlMs: 1000,
    });
    const event = {
      tool: "report",
      sessionID: "child",
      agent: "build",
      input: {
        filesChanged: [],
        gateCommand: "echo ok",
        gateOutput: "ok",
        criteria: [{ criterion: "x", verdict: "PASS", evidence: "e" }],
      },
    };
    // Should NOT throw despite expired spec, because build is disabled.
    await handleReceiptValidation(ctx, event);
  });
});

describe("handleMandatoryReview", () => {
  it("blocks when review is pending", async () => {
    const ctx = createMockContext({
      sessions: { orch: { agent: "orchestrate" } },
    });
    await ctx.storage.set(reviewPendingKey("orch"), true);
    const event = {
      tool: "subagent",
      sessionID: "orch",
      agent: "orchestrate",
      input: { agent: "docs" },
    };
    await assert.rejects(() => handleMandatoryReview(ctx, event), /must delegate to the "review"/);
  });

  it("sets pending when delegating to implementation agent", async () => {
    const ctx = createMockContext({
      sessions: { orch: { agent: "orchestrate" } },
    });
    const event = {
      tool: "subagent",
      sessionID: "orch",
      agent: "orchestrate",
      input: { agent: "code" },
    };
    await handleMandatoryReview(ctx, event);
    const pending = await ctx.storage.get(reviewPendingKey("orch"));
    assert.strictEqual(pending, true);
  });

  it("clears pending when delegating to review", async () => {
    const ctx = createMockContext({
      sessions: { orch: { agent: "orchestrate" } },
    });
    await ctx.storage.set(reviewPendingKey("orch"), true);
    const event = {
      tool: "subagent",
      sessionID: "orch",
      agent: "orchestrate",
      input: { agent: "review" },
    };
    await handleMandatoryReview(ctx, event);
    const pending = await ctx.storage.get(reviewPendingKey("orch"));
    assert.strictEqual(pending, false);
  });

  it("is a no-op for non-orchestrate agents", async () => {
    const ctx = createMockContext({
      sessions: { build: { agent: "build" } },
    });
    const event = {
      tool: "subagent",
      sessionID: "build",
      agent: "build",
      input: { agent: "code" },
    };
    await handleMandatoryReview(ctx, event); // should not throw
  });
});

describe("handleReviewTrigger", () => {
  it("logs a warning for implementation agents", async () => {
    const ctx = createMockContext({
      sessions: { s: { agent: "code" } },
    });
    const event = {
      status: "completed",
      tool: "report",
      sessionID: "s",
      agent: "code",
      input: {},
    };
    await handleReviewTrigger(ctx, event);
    assert.ok(ctx._logs.some((l) => l.level === "warn" && l.message.includes("MANDATORY")));
  });

  it("does not log for non-implementation agents", async () => {
    const ctx = createMockContext({
      sessions: { s: { agent: "review" } },
    });
    const event = {
      status: "completed",
      tool: "report",
      sessionID: "s",
      agent: "review",
      input: {},
    };
    await handleReviewTrigger(ctx, event);
    assert.ok(!ctx._logs.some((l) => l.level === "warn"));
  });
});

describe("handleShapeCheck", () => {
  it("logs advisory when required identifiers are missing", async () => {
    const fs = await import("node:fs/promises");
    const tmpFile = "/tmp/opencode/test-delegation/scratchpad2.txt";
    await fs.mkdir("/tmp/opencode/test-delegation", { recursive: true });
    await fs.writeFile(tmpFile, "no marker", "utf8");
    const ctx = createMockContext({
      sessions: { child: { agent: "code", parentID: "parent" } },
    });
    await ctx.storage.set(specKey("parent"), {
      required: ["NeedThis"],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    // resolveSpec uses spec:{parent}:{child} or spec:{parent}; seed single-spec key under parent too
    await ctx.storage.set(specKey("child"), {
      required: ["NeedThis"],
      createdAt: Date.now(),
      ttlMs: 60_000,
    });
    const event = {
      tool: "write",
      sessionID: "child",
      agent: "code",
      input: { path: tmpFile },
    };
    await handleShapeCheck(ctx, event);
    assert.ok(ctx._logs.some((l) => l.level === "info" && l.message.includes("NeedThis")));
  });

  it("is a no-op for build/plan sessions", async () => {
    const ctx = createMockContext({
      sessions: { child: { agent: "build" } },
    });
    const event = {
      tool: "write",
      sessionID: "child",
      agent: "build",
      input: { path: "/tmp/opencode/test-delegation/x.txt" },
    };
    await handleShapeCheck(ctx, event);
    assert.strictEqual(ctx._logs.length, 0);
  });
});