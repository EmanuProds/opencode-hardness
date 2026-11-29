/* ------------------------------------------------------------------ */
/* Default values                                                     */
/* ------------------------------------------------------------------ */

import { homedir } from "os";
import { join } from "path";

export const NAMESPACE = "memory";
export const DB_PATH = join(homedir(), ".config", "opencode", "memory", "memory.db");
export const FTS_SHAPE = "key,value|unicode61";
