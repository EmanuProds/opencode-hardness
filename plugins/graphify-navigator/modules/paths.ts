/* ------------------------------------------------------------------ */
/* Path / project root helpers                                        */
/* ------------------------------------------------------------------ */

import { existsSync } from "node:fs";

export function findRepoRoot(startDir: string): string | null {
  let dir = startDir;
  while (dir !== "/") {
    if (
      existsSync(dir + "/graphify-out/graph.json") ||
      existsSync(dir + "/.git")
    ) {
      return dir;
    }
    const parent = dir.substring(0, dir.lastIndexOf("/"));
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
