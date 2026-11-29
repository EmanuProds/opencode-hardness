import { describe, it } from "node:test";
import assert from "node:assert";
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { findRepoRoot, getGraphAge, type PluginOptions } from "./modules/core.ts";

describe("graphify-navigator helpers", () => {
  const testDir = join(tmpdir(), `graphify-test-${Date.now()}`);

  const defaultOptions: PluginOptions = {
    gitCacheTtlMs: 30_000,
    maxGraphAgeMs: 7 * 24 * 60 * 60 * 1000,
    strictMode: false,
  };

  async function setup() {
    await rm(testDir, { recursive: true, force: true });
    await mkdir(testDir, { recursive: true });
    await mkdir(join(testDir, ".git"), { recursive: true });
  }

  async function teardown() {
    await rm(testDir, { recursive: true, force: true });
  }

  it("findRepoRoot finds .git directory", async () => {
    await setup();
    try {
      const root = findRepoRoot(testDir);
      assert.ok(root !== null, "should find repo root");
      assert.ok(root.endsWith(testDir), `root should be test dir, got ${root}`);
    } finally {
      await teardown();
    }
  });

  it("findRepoRoot returns null for non-repo directory", async () => {
    const nonRepo = join(tmpdir(), `non-repo-${Date.now()}`);
    await mkdir(nonRepo, { recursive: true });
    try {
      const root = findRepoRoot(nonRepo);
      assert.strictEqual(root, null, "should return null for non-repo");
    } finally {
      await rm(nonRepo, { recursive: true, force: true });
    }
  });

  it("getGraphAge reports missing graph", async () => {
    await setup();
    try {
      const state = getGraphAge(testDir, defaultOptions);
      assert.strictEqual(state.exists, false);
      assert.strictEqual(state.stale, true);
      assert.strictEqual(state.validJson, false);
      assert.strictEqual(state.ageMs, null);
      assert.strictEqual(state.ageHuman, null);
    } finally {
      await teardown();
    }
  });

  it("getGraphAge reports fresh graph when newer than commit", async () => {
    await setup();
    try {
      await mkdir(join(testDir, "graphify-out"), { recursive: true });
      await writeFile(join(testDir, "graphify-out", "graph.json"), '{"nodes":[]}');
      const state = getGraphAge(testDir, defaultOptions);
      assert.strictEqual(state.exists, true);
      assert.strictEqual(state.stale, false, "fresh graph should not be stale");
      assert.ok(state.mtime instanceof Date);
      assert.strictEqual(state.validJson, true);
      assert.ok(typeof state.ageMs === "number" && state.ageMs >= 0);
      assert.ok(typeof state.ageHuman === "string" && state.ageHuman.length > 0);
    } finally {
      await teardown();
    }
  });

  it("getGraphAge reports invalid JSON", async () => {
    await setup();
    try {
      await mkdir(join(testDir, "graphify-out"), { recursive: true });
      await writeFile(join(testDir, "graphify-out", "graph.json"), 'not valid json');
      const state = getGraphAge(testDir, defaultOptions);
      assert.strictEqual(state.exists, true);
      assert.strictEqual(state.validJson, false);
    } finally {
      await teardown();
    }
  });

  it("getGraphAge reports missing nodes array", async () => {
    await setup();
    try {
      await mkdir(join(testDir, "graphify-out"), { recursive: true });
      await writeFile(join(testDir, "graphify-out", "graph.json"), '{"edges":[]}');
      const state = getGraphAge(testDir, defaultOptions);
      assert.strictEqual(state.exists, true);
      assert.strictEqual(state.validJson, false);
    } finally {
      await teardown();
    }
  });

  it("getGraphAge respects maxGraphAgeMs", async () => {
    await setup();
    try {
      await mkdir(join(testDir, "graphify-out"), { recursive: true });
      await writeFile(join(testDir, "graphify-out", "graph.json"), '{"nodes":[]}');
      // Small delay to ensure file mtime < now
      await new Promise((r) => setTimeout(r, 10));
      const options: PluginOptions = { ...defaultOptions, maxGraphAgeMs: 0 }; // any age is stale
      const state = getGraphAge(testDir, options);
      assert.strictEqual(state.exists, true);
      assert.strictEqual(state.stale, true, "graph should be stale when maxGraphAgeMs is 0");
    } finally {
      await teardown();
    }
  });

  it("getGraphAge uses custom graphPath", async () => {
    await setup();
    try {
      const customPath = join(testDir, "custom-graph.json");
      await writeFile(customPath, '{"nodes":[]}');
      const options: PluginOptions = { ...defaultOptions, graphPath: customPath };
      const state = getGraphAge(testDir, options);
      assert.strictEqual(state.exists, true);
      assert.strictEqual(state.graphPath, customPath);
    } finally {
      await teardown();
    }
  });
});