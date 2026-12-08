/** Default budget for general chat and long-form generation. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 65_536;
/** Shared ceiling for configurable output budgets. */
export const OUTPUT_TOKEN_INPUT_MAX = 131_072;

export function getOutputTokenInputMax(modelOutputLimit?: number): number {
  return modelOutputLimit !== undefined &&
    Number.isFinite(modelOutputLimit) &&
    modelOutputLimit > 0
    ? Math.min(OUTPUT_TOKEN_INPUT_MAX, modelOutputLimit)
    : OUTPUT_TOKEN_INPUT_MAX;
}

/** Preserve omitted budgets; bound explicit budgets by the app and model limits. */
export function limitOutputTokens(
  requested: number | undefined,
  modelOutputLimit: number | undefined
): number | undefined {
  if (requested === undefined) return undefined;
  return Math.min(requested, getOutputTokenInputMax(modelOutputLimit));
}
