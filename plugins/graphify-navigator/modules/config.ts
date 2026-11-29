/* ------------------------------------------------------------------ */
/* Plugin options                                                     */
/* ------------------------------------------------------------------ */

export interface PluginOptions {
  graphPath?: string;
}

export function resolveOptions(options: unknown): PluginOptions {
  const globalOptions = (options as PluginOptions) ?? {};
  return {
    graphPath: globalOptions.graphPath,
  };
}
