import { describe, it } from "node:test";
import assert from "node:assert";

// Import pure helpers and the plugin entrypoint.
import scopeGuardPlugin, {
  extensionOf,
  normalizePath,
  isInsideScope,
  KNOWN_TOOLS,
  isKnownTool,
  matchesSecretPath,
  matchesSecretContent,
  denialSecretMessage,
  resolveSecretPathPatterns,
  resolveSecretContentPatterns,
  DEFAULT_SECRET_PATH_PATTERNS,
  DEFAULT_SECRET_CONTENT_PATTERNS,
} from "./main.ts";

// Escopos de teste (não dependem de defaults hardcoded do plugin).
const TEST_STACK_SCOPES: Record<string, { dir: string; exts: string[] }> = {
  code: { dir: "plugins/", exts: [".ts", ".js", ".json"] },
  database: { dir: "database/", exts: [".sql", ".yaml", ".yml"] },
  docs: { dir: "", exts: [".md"] },
};

function denialMessage(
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

describe("scope-guard helpers", () => {
  describe("extensionOf", () => {
    it("extracts extension from path", () => {
      assert.strictEqual(extensionOf("src/main.go"), ".go");
      assert.strictEqual(extensionOf("interface/web/app.tsx"), ".tsx");
      assert.strictEqual(extensionOf("database/schema.sql"), ".sql");
    });
    it("handles query strings and fragments", () => {
      assert.strictEqual(extensionOf("file.ts?query=1"), ".ts");
      assert.strictEqual(extensionOf("file.ts#section"), ".ts");
    });
    it("returns empty for no extension", () => {
      assert.strictEqual(extensionOf("README"), "");
      assert.strictEqual(extensionOf("file"), "");
    });
  });

  describe("normalizePath", () => {
    it("removes leading ./ and /", () => {
      assert.strictEqual(normalizePath("./src/file.ts"), "src/file.ts");
      assert.strictEqual(normalizePath("/src/file.ts"), "src/file.ts");
    });
    it("extracts project-relative path when .git/ is present", () => {
      const result = normalizePath("/home/user/project/.git/config");
      assert.strictEqual(result, "project/.git/config");
    });
    it("extracts project-relative path when package.json is present", () => {
      const result = normalizePath("/home/user/project/package.json");
      assert.strictEqual(result, "project/package.json");
    });
    it("returns as-is when no project marker found", () => {
      const result = normalizePath("/home/user/random/path/file.ts");
      assert.strictEqual(result, "home/user/random/path/file.ts");
    });
  });

  describe("isInsideScope", () => {
    it("allows plugin files for code", () => {
      assert.ok(isInsideScope("plugins/scope-guard/main.ts", TEST_STACK_SCOPES["code"]));
      assert.ok(isInsideScope("plugins/scope-guard/modules/paths.ts", TEST_STACK_SCOPES["code"]));
    });
    it("allows database files for database", () => {
      assert.ok(isInsideScope("database/schema.sql", TEST_STACK_SCOPES["database"]));
      assert.ok(isInsideScope("database/config.yaml", TEST_STACK_SCOPES["database"]));
    });
    it("denies wrong extension for code (.go is not allowed)", () => {
      assert.ok(!isInsideScope("plugins/x.go", TEST_STACK_SCOPES["code"]));
    });
    it("denies wrong directory for code", () => {
      assert.ok(!isInsideScope("database/schema.sql", TEST_STACK_SCOPES["code"]));
    });
    it("does NOT falsely allow a sibling dir containing the scope name", () => {
      // "plugins/database/x.sql" must NOT match the `database/` scope
      // (substring match would incorrectly allow it).
      assert.ok(
        !isInsideScope("plugins/database/x.sql", TEST_STACK_SCOPES["database"]),
      );
    });
    it("denies path with no extension", () => {
      assert.ok(!isInsideScope("plugins/Makefile", TEST_STACK_SCOPES["code"]));
    });
    it("docs allows any .md file (no dir restriction)", () => {
      assert.ok(isInsideScope("README.md", TEST_STACK_SCOPES["docs"]));
      assert.ok(isInsideScope("AGENTS.md", TEST_STACK_SCOPES["docs"]));
      assert.ok(isInsideScope("plugins/scope-guard/README.md", TEST_STACK_SCOPES["docs"]));
    });
    it("docs denies non-md files", () => {
      assert.ok(!isInsideScope("plugins/scope-guard/main.ts", TEST_STACK_SCOPES["docs"]));
    });
  });

  describe("KNOWN_TOOLS", () => {
    it("contains standard tools", () => {
      assert.ok(KNOWN_TOOLS.has("read"));
      assert.ok(KNOWN_TOOLS.has("edit"));
      assert.ok(KNOWN_TOOLS.has("shell"));
    });
    it("contains delegation tools", () => {
      assert.ok(KNOWN_TOOLS.has("delegation_spec"));
      assert.ok(KNOWN_TOOLS.has("delegation_report"));
      assert.ok(KNOWN_TOOLS.has("delegation_receipt"));
    });
    it("contains memory tools", () => {
      assert.ok(KNOWN_TOOLS.has("memory_store"));
      assert.ok(KNOWN_TOOLS.has("memory_recall"));
    });
    it("contains automation tool", () => {
      assert.ok(KNOWN_TOOLS.has("automation"));
    });
  });

  describe("isKnownTool", () => {
    it("accepts standard and dotted tools", () => {
      assert.equal(isKnownTool("read"), true);
      assert.equal(isKnownTool("memory.recall"), true);
    });
    it("accepts MCP tools from declared servers only", () => {
      assert.equal(isKnownTool("context7_get-library-docs", ["context7", "shadcn"]), true);
      assert.equal(isKnownTool("anytype.get_object", ["anytype"]), true);
      assert.equal(isKnownTool("unknown_server_call", ["context7"]), false);
      assert.equal(isKnownTool("context7_", ["context7"]), false);
    });
    it("rejects unknown non-MCP tools", () => {
      assert.equal(isKnownTool("finish"), false);
    });
  });

  describe("denialMessage", () => {
    it("formats message correctly", () => {
      const msg = denialMessage("code", TEST_STACK_SCOPES["code"], "database/schema.sql");
      assert.ok(msg.includes("code"));
      assert.ok(msg.includes("plugins/"));
      assert.ok(msg.includes(".ts"));
      assert.ok(msg.includes("database/schema.sql"));
    });
  });
});

describe("scope-guard hooks (mock ctx)", () => {
  type HookRecord = Array<{ name: string; cb: unknown }>;

  function makeMockCtx() {
    const permissionHooks: HookRecord = [];
    const toolHooks: HookRecord = [];
    const storage = new Map<string, unknown>();
    const sessions = new Map<string, { agent?: string; parentID?: string }>();
    let options: unknown = {};
    let agentTransformCb: ((editor: unknown) => void) | null = null;

    const ctx: any = {
      get options() {
        return options;
      },
      set options(v: unknown) {
        options = v;
      },
      permission: {
        hook: async (_name: string, cb: unknown) => {
          permissionHooks.push({ name: _name, cb });
        },
      },
      tool: {
        hook: async (_name: string, cb: unknown) => {
          toolHooks.push({ name: _name, cb });
        },
      },
      agent: {
        transform: (cb: (editor: unknown) => void) => {
          agentTransformCb = cb;
        },
      },
      session: {
        get: async ({ sessionID }: { sessionID: string }) =>
          sessions.get(sessionID) ?? { agent: "unknown" },
      },
      storage: {
        get: async (key: string) => storage.get(key),
        set: async (key: string, value: unknown) => {
          storage.set(key, value);
        },
      },
      setOptions: (o: unknown) => {
        ctx.options = { ...(ctx.options ?? {}), ...o };
      },
    };

    return {
      ctx,
      permissionHooks,
      toolHooks,
      storage,
      sessions,
      setOptions(o: unknown) {
        ctx.options = o;
      },
      setSession(
        sessionID: string,
        s: { agent?: string; parentID?: string },
      ) {
        sessions.set(sessionID, s);
      },
      async runPermissionEvaluate(event: any) {
        const hook = permissionHooks.find((h) => h.name === "evaluate");
        assert.ok(hook, "permission.hook('evaluate') not registered");
        await (hook.cb as (event: any) => void)(event);
      },
      async runToolBefore(event: any) {
        const hook = toolHooks.find((h) => h.name === "execute.before");
        assert.ok(hook, "tool.hook('execute.before') not registered");
        await (hook.cb as (event: any) => void)(event);
      },
      async runAgentTransform() {
        assert.ok(agentTransformCb, "agent.transform not registered");
        const agents = new Map<string, { permissions: unknown[] }>();
        const editor = {
          get(id: string) {
            if (!agents.has(id)) agents.set(id, { permissions: [] });
            return agents.get(id);
          },
        };
        agentTransformCb(editor);
        return agents;
      },
    };
  }

  it("permission.hook allows in-scope write", async () => {
    const { ctx, runPermissionEvaluate } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    // code writing to plugins/scope-guard/main.ts is allowed (no throw, no deny).
    await runPermissionEvaluate({
      effect: "allow",
      action: "write",
      agent: "code",
      resources: ["plugins/scope-guard/main.ts"],
    });
  });

  it("permission.hook denies out-of-scope write resource", async () => {
    const { ctx, runPermissionEvaluate } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    // code writing to database/schema.sql must be denied via event.effect.
    const event: any = {
      effect: "allow",
      action: "write",
      agent: "code",
      resources: ["database/schema.sql"],
    };
    await runPermissionEvaluate(event);
    assert.strictEqual(event.effect, "deny");
    assert.ok(
      event.message.includes("blocked by scope-guard"),
      "message should mention scope-guard",
    );
    assert.ok(event.message.includes("code"));
    assert.ok(event.message.includes("database/schema.sql"));
  });

  it("execute.before write: edit in-scope passes", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await runToolBefore({
      tool: "edit",
      agent: "code",
      sessionID: "s1",
      input: { filePath: "plugins/scope-guard/main.ts" },
    });
  });

  it("execute.before write: edit out-of-scope throws", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await assert.rejects(
      runToolBefore({
        tool: "edit",
        agent: "code",
        sessionID: "s1",
        input: { filePath: "web/app.tsx" },
      }),
      (err: Error) => {
        assert.ok(err.message.includes("blocked by scope-guard"));
        assert.ok(err.message.includes("code"));
        return true;
      },
    );
  });

  it("execute.before shell redirect out-of-scope throws", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    // code redirecting into database/ (wrong dir + wrong ext for code).
    await assert.rejects(
      runToolBefore({
        tool: "shell",
        agent: "code",
        sessionID: "s1",
        input: { command: 'echo x > database/evil.sql' },
      }),
      (err: Error) => {
        assert.ok(err.message.includes("blocked by scope-guard"));
        return true;
      },
    );
  });

  it("execute.before shell redirect in-scope passes", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await runToolBefore({
      tool: "shell",
      agent: "code",
      sessionID: "s1",
      input: { command: 'echo x > plugins/evil.ts' },
    });
  });

  it("execute.before shell with no redirect passes", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await runToolBefore({
      tool: "shell",
      agent: "code",
      sessionID: "s1",
      input: { command: 'echo "hello world"' },
    });
  });

  it("execute.before unknown tool (e.g. finish) throws immediately", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await assert.rejects(
      runToolBefore({ tool: "finish", agent: "code", sessionID: "s1" }),
      (err: Error) => {
        assert.ok(err.message.includes("not a known OpenCode tool"));
        return true;
      },
    );
  });

  it("execute.before known tool read passes (loop detection not exceeded)", async () => {
    const { ctx, runToolBefore } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    await runToolBefore({ tool: "read", agent: "code", sessionID: "s1" });
  });

  it("concurrency: 6th orchestrate subagent throws when limit is 5", async () => {
    const { ctx, runToolBefore, setSession } = makeMockCtx();
    setSession("s1", { agent: "orchestrate" });
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    // Launch 5 subagents (slots 1..5).
    for (let i = 0; i < 5; i++) {
      await runToolBefore({
        tool: "subagent",
        agent: "orchestrate",
        sessionID: "s1",
      });
    }
    // Mark a recent report so stuck-slot recovery does not reset the counter.
    await ctx.storage.set("last-report:s1", Date.now() - 5000);
    // The 6th must be blocked.
    await assert.rejects(
      runToolBefore({
        tool: "subagent",
        agent: "orchestrate",
        sessionID: "s1",
      }),
      (err: Error) => {
        assert.ok(
          err.message.includes("already has 5 subagents running concurrently"),
        );
        return true;
      },
    );
  });

  it("concurrency: delegation_report frees a slot", async () => {
    const { ctx, runToolBefore, setSession, storage } = makeMockCtx();
    setSession("parent", { agent: "orchestrate" });
    setSession("sub", { agent: "code", parentID: "parent" });
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    // Launch one subagent -> slot = 1.
    await runToolBefore({
      tool: "subagent",
      agent: "orchestrate",
      sessionID: "parent",
    });
    let val = (await storage.get("active-subagents:parent")) as number;
    assert.strictEqual(val, 1);
    // Deliver a success report -> slot freed.
    await runToolBefore({
      tool: "delegation.report",
      agent: "code",
      sessionID: "sub",
      input: { verdict: "pass" },
    });
    val = (await storage.get("active-subagents:parent")) as number;
    assert.strictEqual(val, 0);
  });

  it("loop detection: same tool beyond maxCallsPerTool throws", async () => {
    const { ctx, runToolBefore, setOptions } = makeMockCtx();
    setOptions({ maxCallsPerTool: 2, loopWindowMs: 60_000, maxTotalCalls: 200 });
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    for (let i = 0; i < 2; i++) {
      await runToolBefore({ tool: "read", agent: "code", sessionID: "s1" });
    }
    let threw = false;
    try {
      await runToolBefore({
        tool: "read",
        agent: "code",
        sessionID: "s1",
      });
    } catch (err) {
      threw = true;
      assert.ok((err as Error).message.includes("called 3 times"));
    }
    assert.ok(threw, "3rd read within the window should be blocked");
  });

  it("agent.transform reapplies built-in policies", async () => {
    const { ctx, runAgentTransform } = makeMockCtx();
    await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
    await scopeGuardPlugin.setup(ctx);
    const agents = await runAgentTransform();
    // `plan` should have its edit-deny + plan-allow policies re-applied.
    const plan = agents.get("plan");
    assert.ok(plan, "plan agent should exist after transform");
    const hasDenyEdit = plan.permissions.some(
      (p: any) => p.action === "edit" && p.effect === "deny",
    );
    assert.ok(hasDenyEdit, "plan edit-deny policy should be re-applied");
  });
});

describe("scope-guard secret blocking (helpers)", () => {
  const secretPaths = resolveSecretPathPatterns(undefined);
  const secretContents = resolveSecretContentPatterns(undefined);

  describe("matchesSecretPath", () => {
    it("blocks ~/.ssh/** paths", () => {
      assert.ok(matchesSecretPath("~/.ssh/id_rsa", secretPaths));
      assert.ok(matchesSecretPath("~/.ssh/id_ed25519", secretPaths));
      const home = process.env.HOME || process.env.USERPROFILE || "";
      assert.ok(matchesSecretPath(`${home}/.ssh/config`, secretPaths));
    });

    it("blocks ~/.config/opencode/secrets/** paths", () => {
      assert.ok(
        matchesSecretPath("~/.config/opencode/secrets/api.key", secretPaths),
      );
      assert.ok(
        matchesSecretPath(
          "~/.config/opencode/secrets/prod/database.yml",
          secretPaths,
        ),
      );
    });

    it("blocks ~/.aws/** paths", () => {
      assert.ok(matchesSecretPath("~/.aws/credentials", secretPaths));
      assert.ok(matchesSecretPath("~/.aws/config", secretPaths));
    });

    it("blocks *.env and *.pem files", () => {
      assert.ok(matchesSecretPath(".env", secretPaths));
      assert.ok(matchesSecretPath(".env.local", secretPaths));
      assert.ok(matchesSecretPath("server.pem", secretPaths));
      assert.ok(matchesSecretPath("id_rsa", secretPaths));
    });

    it("does NOT block normal project files", () => {
      assert.ok(!matchesSecretPath("src/main.ts", secretPaths));
      assert.ok(!matchesSecretPath("database/schema.sql", secretPaths));
      assert.ok(!matchesSecretPath("README.md", secretPaths));
    });
  });

  describe("matchesSecretContent", () => {
    it("detects AWS Access Key ID", () => {
      const m = matchesSecretContent(
        'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
        secretContents,
      );
      assert.ok(m?.matched);
      assert.ok(m?.pattern.includes("AKIA"));
    });

    it("detects OpenAI API key", () => {
      const m = matchesSecretContent(
        'OPENAI_API_KEY=sk-proj-abc123def456ghi789jkl012mno345pqr678stu901vwx234yza567bcd890efg123hij456klm789nopqr012st',
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("detects Anthropic API key", () => {
      const m = matchesSecretContent(
        'ANTHROPIC_API_KEY=sk-ant-api03-abc123def456ghi789jkl012mno345pqr678stu901vwx234yza567bcd890efg123hij456klm789nopqr012stuv',
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("detects GitHub PAT", () => {
      const m = matchesSecretContent(
        // GH_PAT pattern requires 36+ chars after ghp_ prefix
      'GH_PAT=ghp_' + 'b'.repeat(40),
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("detects Stripe live key", () => {
      // Construct at runtime to avoid GitHub secret scanning false positive
      const stripeKey = "sk_live_" + "a".repeat(30);
      const m = matchesSecretContent(`STRIPE_KEY=${stripeKey}`, secretContents);
      assert.ok(m?.matched);
    });

    it("detects Google API key", () => {
      // AIza prefix + 35 chars
      const googleKey = "AIzaSy" + "c".repeat(35);
      const m = matchesSecretContent(`GOOGLE_KEY=${googleKey}`, secretContents);
      assert.ok(m?.matched);
    });

    it("detects private key PEM", () => {
      const m = matchesSecretContent(
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...',
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("detects generic password assignment", () => {
      const m = matchesSecretContent(
        'database_password = "superSecretPass123"',
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("detects generic api_key assignment", () => {
      const m = matchesSecretContent(
        'api_key = "abcdef1234567890"',
        secretContents,
      );
      assert.ok(m?.matched);
    });

    it("does NOT flag normal code", () => {
      const m = matchesSecretContent(
        'const x = 42; console.log("hello world");',
        secretContents,
      );
      assert.ok(m === null);
    });

    it("does NOT flag short values", () => {
      const m = matchesSecretContent(
        'password = "abc"',
        secretContents,
      );
      assert.ok(m === null);
    });
  });

  describe("denialSecretMessage", () => {
    it("formats path denial message", () => {
      const msg = denialSecretMessage("code", "~/.ssh/id_rsa", "path");
      assert.ok(msg.includes("blocked by scope-guard"));
      assert.ok(msg.includes("code"));
      assert.ok(msg.includes("~/.ssh/id_rsa"));
      assert.ok(msg.includes("caminho"));
    });

    it("formats content denial message", () => {
      const msg = denialSecretMessage("code", "sk-proj-...", "content");
      assert.ok(msg.includes("blocked by scope-guard"));
      assert.ok(msg.includes("code"));
      assert.ok(msg.includes("conteúdo"));
    });
  });

  describe("resolveSecretPathPatterns and resolveSecretContentPatterns", () => {
    it("uses defaults when undefined", () => {
      const paths = resolveSecretPathPatterns(undefined);
      const contents = resolveSecretContentPatterns(undefined);
      assert.ok(paths.length > 0);
      assert.ok(contents.length > 0);
      assert.ok(paths.includes("~/.ssh/**"));
      assert.ok(paths.includes("*.env"));
    });

    it("uses user patterns when provided", () => {
      const paths = resolveSecretPathPatterns(["~/my-secrets/**"]);
      assert.ok(paths.includes("~/my-secrets/**"));
      assert.ok(!paths.includes("~/.ssh/**"));
    });
  });
});
