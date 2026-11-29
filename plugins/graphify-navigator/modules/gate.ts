/* ------------------------------------------------------------------ */
/* Command execution helpers                                          */
/* ------------------------------------------------------------------ */

import { execSync } from "node:child_process";

export function runCommand(command: string, cwd: string): string | null {
  try {
    return execSync(command, { cwd, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
