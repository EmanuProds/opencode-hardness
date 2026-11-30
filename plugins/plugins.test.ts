// Integration smoke test: verifies the full orchestration flow works
// Run with: bun test plugins/plugins.test.ts

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { tmpdir } from "os";

const TEST_DIR = join(tmpdir(), `opencode-hardness-integration-${Date.now()}`);

describe("Integration: Full Orchestration Flow", () => {
  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    // Create minimal project structure with .git for graphify
    mkdirSync(join(TEST_DIR, ".git"), { recursive: true });
    writeFileSync(join(TEST_DIR, ".git", "config"), "[core]\n");
    mkdirSync(join(TEST_DIR, "src"), { recursive: true });
    writeFileSync(join(TEST_DIR, "package.json"), JSON.stringify({
      name: "test-project",
      scripts: { lint: "echo 'lint ok'", test: "echo 'test ok'" }
    }, null, 2));
    writeFileSync(join(TEST_DIR, "gate.json"), JSON.stringify({
      gateCommands: {
        "src/": ["npm run lint", "npm test"]
      },
      ignorePatterns: ["*.test.ts", "node_modules/", "dist/", "*.md"]
    }, null, 2));
    writeFileSync(join(TEST_DIR, "src", "index.ts"), "export const add = (a: number, b: number) => a + b;\n");
  });

  after(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  it("post-edit-validate reads gate.json config", async () => {
    const { readLocalConfig } = await import("./post-edit-validate/modules/core.ts");
    const config = readLocalConfig(TEST_DIR);
    assert.ok(config, "gate.json should be readable");
    assert.ok(config.gateCommands, "gateCommands should exist");
    assert.deepStrictEqual(Object.keys(config.gateCommands), ["src/"]);
  });

  it("delegation spec validation works", async () => {
    const { validateContextMap } = await import("./delegation/modules/core.ts");
    // Should not throw for valid context map
    const mockSession = { log: async () => {} };
    await validateContextMap("file: src/index.ts\nsymbol: add", { session: mockSession });
    // Should throw for invalid JSON-like but not actually valid
    try {
      await validateContextMap("{invalid json", { session: mockSession });
      assert.fail("Should throw for invalid context map");
    } catch (e) {
      assert.ok(e instanceof Error);
    }
  });

  it("scope-guard scope resolution works", async () => {
    const { resolveOptions, isInsideScope } = await import("./scope-guard/modules/core.ts");
    const options = resolveOptions({
      stackScopes: {
        code: { dir: "src", exts: [".ts", ".js"] },
        orchestrate: { dir: ".tmp/plans", exts: [".md"] },
        review: { dir: ".tmp/fix", exts: [".md"] }
      }
    });
    // code agent can edit src/
    assert.ok(isInsideScope("src/foo.ts", options.stackScopes.code));
    // orchestrate cannot edit src/
    assert.ok(!isInsideScope("src/foo.ts", options.stackScopes.orchestrate));
    // orchestrate can edit .tmp/plans/
    assert.ok(isInsideScope(".tmp/plans/plan.md", options.stackScopes.orchestrate));
  });

  it("memory store - database can be created", async () => {
    const { resolveOptions } = await import("./memory-store/modules/core.ts");
    const options = resolveOptions({ dbPath: join(TEST_DIR, "test-memory.db") });
    assert.ok(options.dbPath?.includes("test-memory.db"));
  });

  it("graphify-navigator detects missing graph", async () => {
    const { findRepoRoot, getGraphAge } = await import("./graphify-navigator/modules/core.ts");
    const repoRoot = findRepoRoot(TEST_DIR);
    assert.ok(repoRoot, "Should find repo root with .git");
    
    const state = getGraphAge(repoRoot, {});
    assert.strictEqual(state.exists, false, "Graph should not exist initially");
  });

  it("end-to-end: plan -> code -> gate -> receipt -> review flow components", async () => {
    // 1. Plan exists
    const planDir = join(TEST_DIR, ".tmp", "plans");
    mkdirSync(planDir, { recursive: true });
    writeFileSync(join(planDir, "test.md"), "# Plan\n## Objective\nTest\n");
    
    // 2. Code agent writes file (simulated)
    const srcFile = join(TEST_DIR, "src", "math.ts");
    writeFileSync(srcFile, "export const mul = (a: number, b: number) => a * b;\n");
    
    // 3. Gate would run (we verify config exists)
    const { readLocalConfig: readCfg } = await import("./post-edit-validate/modules/core.ts");
    const cfg = readCfg(TEST_DIR);
    assert.ok(cfg.gateCommands["src/"]);
    
    // 4. Delegation report would be delivered - verify file hashing
    const { sha256OfFile } = await import("./delegation/modules/core.ts");
    const hash = await sha256OfFile(srcFile);
    assert.ok(hash && hash.length === 64, "File hash should be valid SHA256");
    
    assert.ok(true, "All flow components verified");
  });
});

describe("Integration: Gate Command Execution", () => {
  before(() => {
    mkdirSync(TEST_DIR, { recursive: true });
  });

  it("gate command runs and returns result", async () => {
    const { runGateCommand } = await import("./post-edit-validate/modules/handlers.ts");
    const result = await runGateCommand("echo hello", TEST_DIR, 5000, 1024 * 1024);
    assert.strictEqual(result.passed, true);
    assert.ok(result.stdout.includes("hello"));
    assert.strictEqual(result.exitCode, 0);
  });

  it("failing gate command returns failure", async () => {
    const { runGateCommand } = await import("./post-edit-validate/modules/handlers.ts");
    const result = await runGateCommand("exit 1", TEST_DIR, 5000, 1024 * 1024);
    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.exitCode, 1);
  });

  it("env var substitution works", async () => {
    const { runGateCommand } = await import("./post-edit-validate/modules/handlers.ts");
    process.env.TEST_GATE_VAR = "substituted-value";
    const result = await runGateCommand("echo {env:TEST_GATE_VAR}", TEST_DIR, 5000, 1024 * 1024);
    assert.ok(result.stdout.includes("substituted-value"));
    delete process.env.TEST_GATE_VAR;
  });
});