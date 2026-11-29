// Handlers for gate execution and delegation integration.
// Imported by main.ts (entrypoint) and uses pure helpers from core.ts.

import { DEFAULT_CACHE_TTL_MS, GateResult, expandEnvVars, sha256OfFile } from "./core.ts";

export async function runGateCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxBuffer: number
): Promise<GateResult> {
  const { execSync } = await import("node:child_process");
  const expanded = expandEnvVars(command);
  const started = Date.now();

  try {
    const output = execSync(expanded, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return {
      passed: true,
      command: expanded,
      stdout: output as string,
      stderr: "",
      exitCode: 0,
      durationMs: Date.now() - started,
    };
  } catch (err: any) {
    const stdout = err.stdout ?? "";
    const stderr = err.stderr ?? "";
    return {
      passed: false,
      command: expanded,
      stdout: typeof stdout === "string" ? stdout : "",
      stderr: typeof stderr === "string" ? stderr : "",
      exitCode: err.status ?? 1,
      durationMs: Date.now() - started,
    };
  }
}

export function recordGatePass(ctx: any, filePath: string, domain: string): void {
  try {
    ctx.storage.set(`gate-pass:${filePath}`, {
      filePath,
      domain,
      passedAt: Date.now(),
    });
  } catch {
    // Storage may not be available in all hosts; non-blocking
  }
}

export { sha256OfFile };
