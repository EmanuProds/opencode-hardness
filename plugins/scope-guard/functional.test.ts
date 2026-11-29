import { describe, it } from "node:test";
import assert from "node:assert";
import path from "node:path";

// Importa o plugin real e seus handlers.
import scopeGuardPlugin, {
  isInsideScope,
  extractWriteTargetsFromShell,
  resolveTargetPath,
  denialMessage,
  handlePermissionEvaluate,
  handleToolBeforeWrite,
  handleToolBeforeConcurrency,
  handleToolBeforeReport,
  handleToolBeforeLoop,
  handleAgentTransform,
} from "./main.ts";

// Escopos de teste (não dependem de defaults hardcoded do plugin).
const TEST_STACK_SCOPES: Record<string, { dir: string; exts: string[] }> = {
  orchestrate: { dir: ".tmp/plans", exts: [".md"] },
  review: { dir: ".tmp/fix", exts: [".md"] },
  code: { dir: "plugins/", exts: [".ts", ".js", ".json"] },
  database: { dir: "database/", exts: [".sql", ".yaml", ".yml"] },
  docs: { dir: "", exts: [".md"] },
};

function makeMockCtx() {
  const permissionHooks: Array<{ name: string; cb: unknown }> = [];
  const toolHooks: Array<{ name: string; cb: unknown }> = [];
  const storage = new Map<string, unknown>();
  const sessions = new Map<string, { agent?: string; parentID?: string }>();
  let options: unknown = {};
  let agentTransformCb: ((editor: unknown) => void | Promise<void>) | null = null;

  const ctx: any = {
    get options() { return options; },
    set options(v: unknown) { options = v; },
    permission: {
      hook: async (_name: string, cb: unknown) => { permissionHooks.push({ name: _name, cb }); },
    },
    tool: {
      hook: async (_name: string, cb: unknown) => { toolHooks.push({ name: _name, cb }); },
    },
    agent: {
      transform: (cb: (editor: unknown) => void | Promise<void>) => { agentTransformCb = cb; },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) =>
        sessions.get(sessionID) ?? { agent: "unknown" },
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => { storage.set(key, value); },
    },
    setOptions(o: unknown) { ctx.options = { ...(ctx.options ?? {}), ...o }; },
    setSession(sessionID: string, s: { agent?: string; parentID?: string }) {
      sessions.set(sessionID, s);
    },
    async setup() {
      await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES });
      await scopeGuardPlugin.setup(ctx);
    },
    async runPermissionEvaluate(event: any) {
      const hook = permissionHooks.find((h) => h.name === "evaluate");
      assert.ok(hook, "permission.hook('evaluate') não registrado");
      await (hook.cb as (event: any) => void)(event);
      return event;
    },
    async runToolBefore(event: any) {
      const hook = toolHooks.find((h) => h.name === "execute.before");
      assert.ok(hook, "tool.hook('execute.before') não registrado");
      await (hook.cb as (event: any) => void)(event);
      return event;
    },
    async runAgentTransform() {
      assert.ok(agentTransformCb, "agent.transform não registrado");
      const agents = new Map<string, { permissions: unknown[] }>();
      const editor = {
        get(id: string) { if (!agents.has(id)) agents.set(id, { permissions: [] }); return agents.get(id); },
      };
      await agentTransformCb(editor);
      return agents;
    },
  };

  return ctx;
}

describe("scope-guard — validação funcional completa (plugin real)", () => {
  describe("1. permission.hook('evaluate') — gate oficial", () => {
    it("permitir escrita dentro do escopo (não nega)", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const ev: any = {
        effect: "allow", action: "write", agent: "code",
        resources: ["plugins/scope-guard/main.ts"],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "allow");
    });

    it("negar escrita fora do escopo (define effect=deny)", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const ev: any = {
        effect: "allow", action: "write", agent: "code",
        resources: ["database/schema.sql"],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "deny");
      assert.ok(result.message.includes("blocked by scope-guard"));
      assert.ok(result.message.includes("code"));
      assert.ok(result.message.includes("database/schema.sql"));
    });

    it("negar caminho absoluto fora do escopo (resolve relativo)", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const abs = path.resolve("database/schema.sql");
      const ev: any = {
        effect: "allow", action: "write", agent: "code", resources: [abs],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "deny");
    });

    it("permitir caminho absoluto dentro do escopo", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const abs = path.resolve("plugins/scope-guard/main.ts");
      const ev: any = {
        effect: "allow", action: "write", agent: "code", resources: [abs],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "allow");
    });

    it("não nega ação não-escrita (read)", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const ev: any = {
        effect: "allow", action: "read", agent: "code",
        resources: ["database/schema.sql"],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "allow");
    });

    it("não nega agente sem scope configurado", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const ev: any = {
        effect: "allow", action: "write", agent: "agente-inexistente",
        resources: ["qualquer/coisa.txt"],
      };
      const result = await ctx.runPermissionEvaluate(ev);
      assert.strictEqual(result.effect, "allow");
    });
  });

  describe("2. tool.hook('execute.before') — rede de segurança", () => {
    it("edit fora do escopo lança erro", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await assert.rejects(
        ctx.runToolBefore({
          tool: "edit", agent: "code", sessionID: "s1",
          input: { filePath: "database/schema.sql" },
        }),
        (err: Error) => err.message.includes("blocked by scope-guard")
      );
    });

    it("edit dentro do escopo passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await ctx.runToolBefore({
        tool: "edit", agent: "code", sessionID: "s1",
        input: { filePath: "plugins/scope-guard/main.ts" },
      });
    });

    it("write dentro do escopo passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await ctx.runToolBefore({
        tool: "write", agent: "database", sessionID: "s1",
        input: { filePath: "database/schema.sql" },
      });
    });

    it("shell com redirecionamento fora do escopo lança erro", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await assert.rejects(
        ctx.runToolBefore({
          tool: "shell", agent: "code", sessionID: "s1",
          input: { command: 'echo x > database/evil.sql' },
        }),
        (err: Error) => err.message.includes("blocked by scope-guard")
      );
    });

    it("shell com redirecionamento dentro do escopo passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await ctx.runToolBefore({
        tool: "shell", agent: "code", sessionID: "s1",
        input: { command: 'echo x > plugins/evil.ts' },
      });
    });

    it("shell sem redirecionamento passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await ctx.runToolBefore({
        tool: "shell", agent: "code", sessionID: "s1",
        input: { command: 'echo "hello"' },
      });
    });

    it("caminho absoluto dentro do escopo passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const abs = path.resolve("plugins/scope-guard/main.ts");
      await ctx.runToolBefore({
        tool: "edit", agent: "code", sessionID: "s1", input: { filePath: abs },
      });
    });

    it("caminho absoluto fora do escopo lança erro", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const abs = path.resolve("database/schema.sql");
      await assert.rejects(
        ctx.runToolBefore({
          tool: "edit", agent: "code", sessionID: "s1", input: { filePath: abs },
        }),
        (err: Error) => err.message.includes("blocked by scope-guard")
      );
    });
  });

  describe("3. Concorrência de subagents (orchestrate, limite 5)", () => {
    it("bloqueia 6º subagent com 5 ativos", async () => {
      const ctx = makeMockCtx();
      ctx.setSession("s1", { agent: "orchestrate" });
      await ctx.setup();
      for (let i = 0; i < 5; i++) {
        await ctx.runToolBefore({ tool: "subagent", agent: "orchestrate", sessionID: "s1" });
      }
      let val = (await ctx.storage.get("active-subagents:s1")) as number;
      assert.strictEqual(val, 5);
      await ctx.storage.set("last-report:s1", Date.now() - 5000);
      await assert.rejects(
        ctx.runToolBefore({ tool: "subagent", agent: "orchestrate", sessionID: "s1" }),
        (err: Error) => err.message.includes("already has 5 subagents")
      );
    });

    it("delegation.report libera slot", async () => {
      const ctx = makeMockCtx();
      ctx.setSession("parent", { agent: "orchestrate" });
      ctx.setSession("sub", { agent: "code", parentID: "parent" });
      await ctx.setup();
      await ctx.runToolBefore({ tool: "subagent", agent: "orchestrate", sessionID: "parent" });
      let val = (await ctx.storage.get("active-subagents:parent")) as number;
      assert.strictEqual(val, 1);
      await ctx.runToolBefore({
        tool: "delegation.report", agent: "code", sessionID: "sub",
        input: { verdict: "pass" },
      });
      val = (await ctx.storage.get("active-subagents:parent")) as number;
      assert.strictEqual(val, 0);
    });
  });

  describe("4. Detecção de loop de execução", () => {
    it("bloqueia ferramenta desconhecida (finish)", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await assert.rejects(
        ctx.runToolBefore({ tool: "finish", agent: "code", sessionID: "s1" }),
        (err: Error) => err.message.includes("not a known OpenCode tool")
      );
    });

    it("bloqueia mesma ferramenta excedendo maxCallsPerTool", async () => {
      const ctx = makeMockCtx();
      await ctx.setOptions({ stackScopes: TEST_STACK_SCOPES, maxCallsPerTool: 2, loopWindowMs: 60_000, maxTotalCalls: 200 });
      await scopeGuardPlugin.setup(ctx);
      for (let i = 0; i < 2; i++) {
        await ctx.runToolBefore({ tool: "read", agent: "code", sessionID: "s1" });
      }
      await assert.rejects(
        ctx.runToolBefore({ tool: "read", agent: "code", sessionID: "s1" }),
        (err: Error) => err.message.includes("called 3 times")
      );
    });

    it("ferramenta conhecida dentro dos limites passa", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      await ctx.runToolBefore({ tool: "read", agent: "code", sessionID: "s1" });
      await ctx.runToolBefore({ tool: "glob", agent: "code", sessionID: "s1" });
    });
  });

  describe("5. agent.transform — repara políticas built-in", () => {
    it("reaplica políticas do plan", async () => {
      const ctx = makeMockCtx();
      await ctx.setup();
      const agents = await ctx.runAgentTransform();
      const plan = agents.get("plan");
      assert.ok(plan, "plan agent existe");
      const hasDenyEdit = plan.permissions.some(
        (p: any) => p.action === "edit" && p.effect === "deny",
      );
      assert.ok(hasDenyEdit, "plan edit-deny reaplicado");
    });
  });

  describe("6. Helpers puros", () => {
    it("isInsideScope nega falso positivo de subdiretório irmão", () => {
      assert.ok(!isInsideScope("plugins/database/x.sql", TEST_STACK_SCOPES["database"]));
    });

    it("extractWriteTargetsFromShell extrai redirecionamentos", () => {
      const targets = extractWriteTargetsFromShell(
        'echo a > out.txt && echo b >> log.txt && cat f | tee result.json',
      );
      assert.deepStrictEqual(targets, ["out.txt", "log.txt", "result.json"]);
    });

    it("resolveTargetPath converte absoluto para relativo", () => {
      const abs = path.resolve("plugins/scope-guard/main.ts");
      const rel = resolveTargetPath(abs);
      assert.ok(rel.startsWith("plugins/"));
      assert.ok(rel.endsWith("main.ts"));
    });

    it("denialMessage formata corretamente", () => {
      const msg = denialMessage("code", TEST_STACK_SCOPES["code"], "database/schema.sql");
      assert.ok(msg.includes("blocked by scope-guard"));
      assert.ok(msg.includes("code"));
      assert.ok(msg.includes("plugins/"));
      assert.ok(msg.includes("database/schema.sql"));
    });
  });
});
