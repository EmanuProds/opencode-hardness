import {
  WRITE_TOOLS,
  IMPLEMENTATION_AGENTS,
  isDelegationEnabled,
  targetOf,
  missingRequiredIdentifiers,
  validateCriteria,
  validateAllowedFiles,
  validateGateCommand,
  isSpecExpired,
  readFileIfPossible,
  resolveSpec,
  specKey,
  specKeyFor,
  reportKey,
  reviewPendingKey,
  reviewRequiredKey,
  globToRegex,
} from "./core.ts";

export async function handleShapeCheck(ctx: any, event: any): Promise<void> {
  if (!WRITE_TOOLS.includes(event.tool)) return;
  const target = targetOf(event.input);
  if (!target) return;
  const child = await ctx.session.get({ sessionID: event.sessionID });
  if (!isDelegationEnabled(child?.agent ?? event.agent)) return;
  if (!child?.parentID) return;
  const parentSession = await ctx.session.get?.({ sessionID: child.parentID });
  if (!isDelegationEnabled(parentSession?.agent)) return;
  const spec = await resolveSpec(ctx, child.parentID, event.sessionID);
  if (!spec || spec.required.length === 0) return;
  const source = await readFileIfPossible(target);
  if (source === undefined) return;
  const missing = missingRequiredIdentifiers(source, spec.required);
  if (missing.length === 0) return;
  await ctx.session.log?.({
    level: "info",
    message:
      `delegation[session=${event.sessionID}]: file "${target}" is missing required identifier(s) ${missing.join(", ")}. ` +
      `Ensure all required identifiers (${spec.required.join(", ")}) appear across ` +
      `the files you changed before delivering delegation_report.`,
  });
}

export async function handleReviewTrigger(ctx: any, event: any): Promise<void> {
  if (event.status !== "completed") return;
  if (event.tool !== "report" && event.tool !== "delegation.report") return;
  const session = await ctx.session.get?.({ sessionID: event.sessionID });
  const agent = session?.agent ?? event.agent ?? "unknown";
  if (!isDelegationEnabled(agent)) return;
  if (!IMPLEMENTATION_AGENTS.includes(agent)) return;
  await ctx.session.log?.({
    level: "warn",
    message:
      `delegation[session=${event.sessionID}][agent=${agent}]: subagent delivered a receipt. ` +
      `MANDATORY: trigger the "review" subagent to validate the work before completing. ` +
      `If review FAILS, it will create a fix plan in .tmp/fix/ and delegate back to "${agent}".`,
  });
}

export async function handleMandatoryReview(ctx: any, event: any): Promise<void> {
  if (event.tool !== "subagent") return;
  const session = await ctx.session?.get?.({ sessionID: event.sessionID });
  const agent = session?.agent ?? event.agent ?? "unknown";
  if (agent !== "orchestrate") return;

  const targetAgent =
    (event.input as Record<string, unknown> | undefined)?.agent ??
    (event.input as Record<string, unknown> | undefined)?.name ??
    "unknown";

  if (IMPLEMENTATION_AGENTS.includes(String(targetAgent))) {
    await ctx.storage.set(reviewPendingKey(event.sessionID), true);
    return;
  }

  if (String(targetAgent) === "review") {
    await ctx.storage.set(reviewPendingKey(event.sessionID), false);
    return;
  }

  const pending = await ctx.storage.get<boolean>(reviewPendingKey(event.sessionID));
  if (pending === true) {
    throw new Error(
      `blocked by delegation-limit: agent "orchestrate" must delegate to the "review" subagent ` +
        `before delegating to "${targetAgent}". Review is mandatory after code/database/contracts ` +
        `delivers a receipt (or fails). Call delegation_spec for review, then delegate to review.`
    );
  }
}

export async function handleReceiptValidation(ctx: any, event: any): Promise<void> {
  if (event.tool !== "report") return;
  const sessionID = event.sessionID;
  const session = await ctx.session.get?.({ sessionID });
  const parentSessionID = session?.parentID;
  const agent = session?.agent ?? event.agent ?? "unknown";
  if (!isDelegationEnabled(agent)) return;
  if (parentSessionID) {
    const parentSession = await ctx.session.get?.({ sessionID: parentSessionID });
    if (!isDelegationEnabled(parentSession?.agent)) return;
  }

  const spec = await resolveSpec(ctx, parentSessionID, sessionID);
  if (!spec) return;

  if (isSpecExpired(spec)) {
    throw new Error(
      `delegation_report blocked: spec for session ${sessionID} expired ` +
        `(created ${new Date(spec.createdAt).toISOString()}, ttl ${spec.ttlMs}ms). ` +
        `Call delegation_spec again to re-declare the shape.`
    );
  }

  if (
    IMPLEMENTATION_AGENTS.includes(agent) &&
    parentSessionID &&
    (await ctx.storage.get<boolean>(reviewRequiredKey(parentSessionID, sessionID))) === true
  ) {
    throw new Error(
      `delegation_report blocked: review is required for subagent session ${sessionID} ` +
        `before another implementation ("${agent}") report can be accepted. ` +
        `Delegate to the "review" subagent first.`
    );
  }

  if (spec.allowedFiles && spec.allowedFiles.length > 0 && event.input.filesChanged) {
    const unauthorized = validateAllowedFiles(
      (event.input.filesChanged as string[]),
      spec.allowedFiles
    );
    if (unauthorized.length > 0) {
      throw new Error(
        `delegation_report blocked: filesChanged contains paths not in allowedFiles: ${unauthorized.join(", ")}`
      );
    }
  }

  if (spec.gateCommand && event.input.gateCommand) {
    const mismatch = validateGateCommand(
      String(event.input.gateCommand),
      spec.gateCommand
    );
    if (mismatch) {
      throw new Error(`delegation_report blocked: ${mismatch}`);
    }
  }

  if (!event.input.gateOutput || !event.input.gateOutput.trim()) {
    throw new Error(
      `delegation_report blocked: gateOutput is empty. The subagent must run the gate command and include its raw output.`
    );
  }

  if (!validateCriteria(event.input.criteria)) {
    throw new Error(
      `delegation_report blocked: criteria array is empty or invalid. At least one criterion with verdict and evidence is required.`
    );
  }

  if (spec.required.length > 0 && event.input.filesChanged) {
    const filesChanged = event.input.filesChanged as string[];
    const fs = await import("node:fs/promises");
    const pathMod = await import("node:path");
    
    // Collect all files to scan: filesChanged + any files in allowedFiles directories
    const filesToScan = new Set<string>(filesChanged);
    
    // If allowedFiles contains directory patterns, scan all files in those directories
    if (spec.allowedFiles && spec.allowedFiles.length > 0) {
      for (const pattern of spec.allowedFiles) {
        // Convert glob pattern to find matching files
        // For directory patterns ending with ** or /*, scan the directory
        const dirPattern = pattern.replace(/\*\*$/, "").replace(/\*$/, "").replace(/\/$/, "");
        if (dirPattern && !dirPattern.includes("*") && !dirPattern.includes("?")) {
          try {
            const fullDir = pathMod.resolve(dirPattern);
            const entries = await fs.readdir(fullDir, { recursive: true });
            for (const entry of entries) {
              const fullPath = pathMod.join(fullDir, entry);
              const stat = await fs.stat(fullPath);
              if (stat.isFile()) {
                filesToScan.add(pathMod.relative(process.cwd(), fullPath));
              }
            }
          } catch {
            // Directory doesn't exist or can't be read; skip
          }
        }
      }
    }
    
    let combined = "";
    for (const file of filesToScan) {
      try {
        combined += await fs.readFile(pathMod.resolve(file), "utf8");
        combined += "\n";
      } catch {
        // Ignore unreadable files; they will fail file-hash binding in report.execute.
      }
    }
    const missing = missingRequiredIdentifiers(combined, spec.required);
    if (missing.length > 0) {
      throw new Error(
        `delegation_report blocked: required identifier(s) ${missing.join(
          ", "
        )} declared by the spec do not appear anywhere in the scanned files ` +
          `(${Array.from(filesToScan).join(", ")}). The declared shape of the artifact ` +
          `is part of the delegation — if the shape was wrong, stop and report it instead ` +
          `of substituting another field.`
      );
    }
  }
}