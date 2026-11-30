import { Plugin } from "@opencode/plugin";

// Re-export core helpers/constants and handlers so existing imports
// (`./delegation.ts`) keep working after the split.
export * from "./modules/core.ts";
export * from "./modules/handlers.ts";

import {
  DEFAULT_TTL_MS,
  PROTOCOL_VERSION,
  WRITE_TOOLS,
  IMPLEMENTATION_AGENTS,
  NON_ORCHESTRATION_AGENTS,
  isDelegationEnabled,
  targetOf,
  validateContextMap,
  specKey,
  specKeyFor,
  reportKey,
  reviewPendingKey,
  reviewRequiredKey,
  resolveSpec,
  sha256OfFile,
} from "./modules/core.ts";
import {
  handleShapeCheck,
  handleReviewTrigger,
  handleMandatoryReview,
  handleReceiptValidation,
} from "./modules/handlers.ts";

export default Plugin.define({
  id: "delegation",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "delegation",
        description:
          "Declare the shape of a delegation, deliver its receipt, read a receipt.",
      });

      editor.add({
        name: "spec",
        description:
          "Declare the shape the delegated artifact must have, before delegating. " +
          "Each required identifier must appear in the files the subagent writes. " +
          "Call this immediately before every delegation.",
        options: { namespace: "delegation", codemode: false },
        input: {
          type: "object",
          properties: {
            required: {
              type: "array",
              items: { type: "string" },
              description:
                "Identifiers that must appear in the written artifact — fields, types, " +
                "exports. A rule with no field to hold its fact needs its field named here.",
            },
            note: { type: "string", description: "Why these identifiers are required." },
            allowedFiles: {
              type: "array",
              items: { type: "string" },
              description:
                "Exact file paths the subagent is allowed to modify. " +
                "delegation_report validates filesChanged against this list.",
            },
            gateCommand: {
              type: "string",
              description:
                "The gate command the subagent must run and include raw output for. " +
                "delegation_report validates gateCommand matches this.",
            },
            contextMap: {
              type: "string",
              description:
                "Graphify context map attached by orchestrator before delegation. " +
                "File paths and symbols the subagent should focus on.",
            },
            ttlMs: {
              type: "number",
              description:
                "Time-to-live in milliseconds after which the spec expires. Defaults to 24h.",
            },
            subagentSessionID: {
              type: "string",
              description:
                "Optional session id of the target subagent. When provided, the spec " +
                "is keyed for that subagent, allowing multiple specs per orchestrator session.",
            },
          },
          required: ["required"],
        },
        execute: async (input, context) => {
          const agent = context?.agent ?? "unknown";
          if (!isDelegationEnabled(agent)) {
            throw new Error(
              `delegation_spec is not available in the "${agent}" agent. ` +
                `Delegation only functions in the orchestration workflow.`
            );
          }
          const required = (input.required ?? []).map((value: unknown) => String(value));
          if (required.length === 0) {
            throw new Error(
              "delegation_spec: `required` must contain at least one identifier. " +
                "A spec with no required identifiers provides no shape guarantee."
            );
          }
          const spec = {
            version: PROTOCOL_VERSION,
            required,
            note: input.note ? String(input.note) : "",
            allowedFiles: (input.allowedFiles ?? []).map((value: unknown) => String(value)),
            gateCommand: input.gateCommand ? String(input.gateCommand) : undefined,
            contextMap: input.contextMap ? String(input.contextMap) : undefined,
            createdAt: Date.now(),
            ttlMs: typeof input.ttlMs === "number" ? input.ttlMs : DEFAULT_TTL_MS,
          };

          await validateContextMap(spec.contextMap, {
            session: { log: ctx.session.log },
          });

          await ctx.storage.set(specKey(context.sessionID), spec);
          if (input.subagentSessionID) {
            await ctx.storage.set(
              specKeyFor(context.sessionID, String(input.subagentSessionID)),
              spec
            );
          }

          return {
            content:
              `spec recorded: ${spec.required.length} required identifier(s) ` +
              `(${spec.required.join(", ") || "none"}). Expires in ${spec.ttlMs}ms. ` +
              `The next subagent write is checked against it.`,
          };
        },
      });

      editor.add({
        name: "report",
        description:
          "Deliver the receipt for the task you just did. This is the only record the " +
          "orchestrator trusts — your prose is not a receipt. Call it once, at the end, " +
          "with the raw output of the gate command you ran.",
        options: { namespace: "delegation", codemode: false },
        input: {
          type: "object",
          properties: {
            objective: { type: "string", description: "What had to be true when you were done." },
            filesChanged: {
              type: "array",
              items: { type: "string" },
              description: "Every file you changed. Empty only if the task changed nothing.",
            },
            gateCommand: { type: "string", description: "The gate command you ran, verbatim." },
            gateOutput: { type: "string", description: "Its raw output, verbatim. Never summarised." },
            criteria: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  criterion: { type: "string" },
                  verdict: { type: "string", description: "PASS, FAIL or UNKNOWN." },
                  evidence: { type: "string", description: "File and line, or the command output." },
                },
                required: ["criterion", "verdict", "evidence"],
              },
              description: "One entry per criterion of the task.",
            },
            blocked: {
              type: "array",
              items: { type: "string" },
              description: "Anything you could not finish, and why. Empty if nothing.",
            },
            notes: { type: "string", description: "Anything else the orchestrator needs." },
            parentSessionID: {
              type: "string",
              description: "The session id that originated this delegation.",
            },
          },
          required: ["objective", "filesChanged", "gateCommand", "gateOutput", "criteria", "blocked"],
        },
        execute: async (input, context) => {
          const agent = context?.agent ?? "unknown";
          if (!isDelegationEnabled(agent)) {
            throw new Error(
              `delegation_report is not available in the "${agent}" agent. ` +
                `Delegation only functions in the orchestration workflow.`
            );
          }
          const receipt = {
            version: PROTOCOL_VERSION,
            objective: String(input.objective ?? ""),
            filesChanged: (input.filesChanged ?? []).map((value: unknown) => String(value)),
            gateCommand: String(input.gateCommand ?? ""),
            gateOutput: String(input.gateOutput ?? ""),
            criteria: (input.criteria ?? []).map((entry: any) => ({
              criterion: String(entry.criterion ?? ""),
              verdict: String(entry.verdict ?? ""),
              evidence: String(entry.evidence ?? ""),
            })),
            blocked: (input.blocked ?? []).map((value: unknown) => String(value)),
            notes: String(input.notes ?? ""),
            agent: context.agent,
            recordedAt: Date.now(),
            parentSessionID: input.parentSessionID ? String(input.parentSessionID) : undefined,
          };

          if (!receipt.objective.trim()) {
            throw new Error("delegation_report: objective is required.");
          }
          if (!receipt.gateCommand.trim() || !receipt.gateOutput.trim()) {
            throw new Error(
              "delegation_report: the gate command and its raw output are required. " +
                "A receipt without the raw output is not a receipt.",
            );
          }
          if (!receipt.criteria || receipt.criteria.length === 0) {
            throw new Error(
              "delegation_report: criteria array is empty. At least one criterion with verdict and evidence is required.",
            );
          }

          const fileHashes: Record<string, string> = {};
          for (const file of receipt.filesChanged) {
            const hash = await sha256OfFile(file);
            if (!hash) {
              throw new Error(
                `delegation_report: could not read/hash file "${file}". ` +
                  `Every changed file must exist and be readable at delivery time.`
              );
            }
            fileHashes[file] = hash;
          }
          receipt.fileHashes = fileHashes;

          await ctx.storage.set(reportKey(context.sessionID), receipt);

          if (IMPLEMENTATION_AGENTS.includes(receipt.agent) && receipt.parentSessionID) {
            await ctx.storage.set(reviewRequiredKey(receipt.parentSessionID, context.sessionID), true);
          }
          if (receipt.agent === "review" && receipt.parentSessionID) {
            // Clear review required for all subagents of this parent
            // We need to find all subagent sessions for this parent
            await ctx.storage.set(reviewRequiredKey(receipt.parentSessionID, context.sessionID), false);
          }

          return {
            content:
              `receipt recorded for "${receipt.objective}": ` +
              `${receipt.filesChanged.length} file(s) changed, ` +
              `${receipt.criteria.length} criterion(s), ` +
              `${receipt.blocked.length} blocked, ` +
              `${Object.keys(fileHashes).length} file hash(es) recorded.`,
          };
        },
      });

      editor.add({
        name: "receipt",
        description:
          "Read the receipt a subagent delivered. Use it instead of trusting the " +
          "subagent's prose or the session outcome.",
        options: { namespace: "delegation", codemode: false },
        input: {
          type: "object",
          properties: { sessionID: { type: "string", description: "The subagent session id." } },
          required: ["sessionID"],
        },
        execute: async (input, context) => {
          const agent = context?.agent ?? "unknown";
          if (context && !isDelegationEnabled(agent)) {
            throw new Error(
              `delegation_receipt is not available in the "${agent}" agent. ` +
                `Delegation only functions in the orchestration workflow.`
            );
          }
          const found = await ctx.storage.get(reportKey(String(input.sessionID)));
          if (!found) {
            return {
              content:
                `no receipt recorded for session ${input.sessionID}. ` +
                `Treat the task as unfinished: the subagent did not deliver one.`,
            };
          }
          return { content: JSON.stringify(found, null, 2) };
        },
      });
    });

    await ctx.tool.hook("execute.after", async (event) => {
      await handleShapeCheck(ctx, event);
    });

    await ctx.tool.hook("execute.after", async (event) => {
      await handleReviewTrigger(ctx, event);
    });

    await ctx.tool.hook("execute.before", async (event) => {
      await handleMandatoryReview(ctx, event);
    });

    await ctx.tool.hook("execute.before", async (event) => {
      await handleReceiptValidation(ctx, event);
    });

    if (ctx.agent?.transform) {
      await ctx.agent.transform((editor) => {
        for (const id of NON_ORCHESTRATION_AGENTS) {
          const agent = editor.get(id);
          if (!agent) continue;
          agent.permissions = [
            ...(agent.permissions ?? []),
            { action: "delegation_spec", resource: "*", effect: "deny" },
            { action: "delegation_report", resource: "*", effect: "deny" },
            { action: "delegation_receipt", resource: "*", effect: "deny" },
          ];
        }
      });
    }
  },
});