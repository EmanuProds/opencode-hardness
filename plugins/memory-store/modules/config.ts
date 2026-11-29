/* ------------------------------------------------------------------ */
/* Plugin options                                                     */
/* ------------------------------------------------------------------ */

export interface PluginOptions {
  dbPath?: string;
  ftsEnabled?: boolean;
}

export function resolveOptions(options: unknown): PluginOptions {
  const globalOptions = (options as PluginOptions) ?? {};
  return {
    dbPath: globalOptions.dbPath,
    ftsEnabled: globalOptions.ftsEnabled,
  };
}
