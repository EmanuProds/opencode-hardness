/* ------------------------------------------------------------------ */
/* Path helpers                                                       */
/* ------------------------------------------------------------------ */

/**
 * Resolves the memory database directory at runtime. No absolute project
 * paths are hardcoded here; the DB lives under the user config home.
 */

import { homedir } from "os";
import { join } from "path";

export function memoryDbDir(): string {
  return join(homedir(), ".config", "opencode", "memory");
}
