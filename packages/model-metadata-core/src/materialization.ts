import { deepClone, stableFingerprint } from "./fingerprint";

export type ModelMetadataBindingMode =
  "manual" | "fillMissing" | "followSource";

export interface ModelMetadataBindingLike {
  mode: ModelMetadataBindingMode;
  sourceId?: string;
  sourceRevision?: string;
  appliedRuleIds?: string[];
  managedPaths?: string[];
  appliedAt?: string;
  fingerprint?: string;
}

/** Minimal persisted model shape shared by desktop and mobile materialization. */
export interface MaterializableModel {
  id: string;
  provider?: string;
  group?: string;
  icon?: string;
  description?: string;
  tokenizerProfileId?: string;
  apiFamily?: string;
  capabilities?: object;
  tokenLimits?: { contextLength?: number; output?: number };
  mediaGenParams?: unknown;
  routing?: {
    preferences?: Partial<Record<string, string[]>>;
    bindings?: object;
    supportedEndpointTypes?: string[];
    discoveredAt?: string;
  };
  metadataBinding?: ModelMetadataBindingLike;
}

/** Metadata fields with a defined model-object mapping. Unknown fields remain safely preserved on the rule. */
export interface MaterializableMetadataProperties {
  group?: string;
  icon?: string;
  description?: string;
  tokenizer?: string;
  apiFamily?: string;
  capabilities?: object;
  contextLength?: number;
  maxOutputTokens?: number;
  mediaGenParams?: unknown;
  protocolPreferences?: object;
}

export interface ModelMetadataFieldChange {
  path: string;
  previous: unknown;
  next: unknown;
}

export interface MaterializeModelMetadataOptions {
  /** Limit an explicit refresh to selected metadata fields. */
  fields?: readonly (keyof MaterializableMetadataProperties)[];
  /** Replace matched values during an explicit preset action. */
  overwrite?: boolean;
  /** Fill blanks during an explicit preset action, regardless of binding mode. */
  fillOnly?: boolean;
  mode?: ModelMetadataBindingMode;
  sourceId?: string;
  sourceRevision?: string;
  appliedRuleIds?: string[];
  now?: string;
}

export interface MaterializeModelMetadataResult<
  TModel extends MaterializableModel,
> {
  model: TModel & MaterializableModel;
  changes: ModelMetadataFieldChange[];
  binding: ModelMetadataBindingLike;
}

function hasValue(value: unknown): boolean {
  return (
    value !== undefined &&
    value !== null &&
    (typeof value !== "string" || value.trim().length > 0)
  );
}

function inferApiFamily(
  properties: MaterializableMetadataProperties,
  provider?: string
): string | undefined {
  if (properties.apiFamily) return properties.apiFamily;
  const group = properties.group?.toLowerCase();
  if (group?.includes("claude")) return "claude";
  if (group?.includes("gemini") || group?.includes("gemma")) return "gemini";
  if (group?.includes("cohere")) return "cohere";
  if (group?.includes("deepseek")) return "deepseek";
  if (group?.includes("qwen")) return "qwen";
  if (group?.includes("grok") || group?.includes("xai")) return "xai";
  if (group?.includes("openai") || group?.includes("gpt")) return "openai";

  switch (provider?.toLowerCase()) {
    case "anthropic":
    case "claude":
      return "claude";
    case "google":
    case "gemini":
    case "vertexai":
      return "gemini";
    case "cohere":
      return "cohere";
    case "deepseek":
      return "deepseek";
    case "qwen":
    case "alibaba":
      return "qwen";
    case "xai":
      return "xai";
    case "openai":
      return "openai";
    default:
      return undefined;
  }
}

/**
 * The single model-write entry for matched metadata. It receives resolved
 * properties rather than consulting a global catalog, so runtime consumers
 * cannot silently rematerialize an already saved model.
 */
export function materializeModelMetadata<
  TModel extends MaterializableModel,
  TProperties extends MaterializableMetadataProperties,
>(
  sourceModel: TModel,
  resolvedProperties: TProperties | undefined,
  options: MaterializeModelMetadataOptions = {}
): MaterializeModelMetadataResult<TModel> {
  const model = deepClone(sourceModel);
  const changes: ModelMetadataFieldChange[] = [];
  const mode =
    options.mode ?? sourceModel.metadataBinding?.mode ?? "fillMissing";
  const managedPaths = new Set(sourceModel.metadataBinding?.managedPaths ?? []);
  const canUpdateManagedPath = (path: string) =>
    !options.fillOnly &&
    mode === "followSource" &&
    sourceModel.metadataBinding?.managedPaths?.includes(path) === true;

  if (mode === "manual" && !options.overwrite && !options.fillOnly) {
    const binding = sourceModel.metadataBinding ?? { mode: "manual" as const };
    return { model, changes, binding };
  }

  if (!resolvedProperties) {
    return {
      model,
      changes,
      binding: sourceModel.metadataBinding ?? { mode },
    };
  }

  const properties: MaterializableMetadataProperties = options.fields
    ? Object.fromEntries(
        options.fields
          .filter((key) => resolvedProperties[key] !== undefined)
          .map((key) => [key, resolvedProperties[key]])
      )
    : resolvedProperties;

  const applyScalar = (
    path: "group" | "icon" | "description" | "tokenizerProfileId" | "apiFamily",
    next: string | undefined
  ) => {
    if (!hasValue(next)) return;
    const previous = model[path];
    if (
      options.overwrite ||
      !hasValue(previous) ||
      canUpdateManagedPath(path)
    ) {
      if (previous !== next) changes.push({ path, previous, next });
      model[path] = deepClone(next);
      managedPaths.add(path);
    }
  };

  applyScalar("group", properties.group);
  applyScalar("icon", properties.icon);
  applyScalar("description", properties.description);
  applyScalar("tokenizerProfileId", properties.tokenizer);
  if (!options.fields || options.fields.includes("apiFamily")) {
    applyScalar("apiFamily", inferApiFamily(properties, model.provider));
  }

  for (const [operation, next] of Object.entries(
    properties.protocolPreferences ?? {}
  )) {
    if (!Array.isArray(next) || !next.every((item) => typeof item === "string"))
      continue;
    const path = `routing.preferences.${operation}`;
    const previous = model.routing?.preferences?.[operation];
    if (
      options.overwrite ||
      !hasValue(previous) ||
      canUpdateManagedPath(path)
    ) {
      if (!valuesEqual(previous, next)) changes.push({ path, previous, next });
      model.routing = {
        ...model.routing,
        preferences: {
          ...model.routing?.preferences,
          [operation]: deepClone(next),
        },
      };
      managedPaths.add(path);
    }
  }

  for (const [key, next] of [
    ["contextLength", properties.contextLength],
    ["output", properties.maxOutputTokens],
  ] as const) {
    if (next === undefined) continue;
    const path = `tokenLimits.${key}`;
    const previous = model.tokenLimits?.[key];
    if (
      options.overwrite ||
      !hasValue(previous) ||
      canUpdateManagedPath(path)
    ) {
      if (previous !== next) {
        changes.push({ path, previous, next });
      }
      model.tokenLimits = {
        ...model.tokenLimits,
        [key]: next,
      };
      managedPaths.add(path);
    }
  }

  for (const [key, value] of Object.entries(properties.capabilities ?? {})) {
    if (!hasValue(value)) continue;
    const path = `capabilities.${key}`;
    const previous = (
      model.capabilities as Record<string, unknown> | undefined
    )?.[key];
    const emptyEffortOptions =
      key === "reasoningEffortOptions" &&
      Array.isArray(previous) &&
      previous.length === 0;
    if (
      options.overwrite ||
      !hasValue(previous) ||
      emptyEffortOptions ||
      canUpdateManagedPath(path)
    ) {
      if (!valuesEqual(previous, value))
        changes.push({ path, previous, next: value });
      model.capabilities = {
        ...(model.capabilities as Record<string, unknown> | undefined),
        [key]: deepClone(value),
      };
      managedPaths.add(path);
    }
  }

  // Media parameters remain a model-owned snapshot until explicitly reapplied.
  if (
    properties.mediaGenParams &&
    (options.overwrite ||
      !model.mediaGenParams ||
      Object.keys(model.mediaGenParams).length === 0)
  ) {
    const previous = model.mediaGenParams;
    model.mediaGenParams = deepClone(properties.mediaGenParams);
    if (!valuesEqual(previous, model.mediaGenParams)) {
      changes.push({
        path: "mediaGenParams",
        previous,
        next: model.mediaGenParams,
      });
    }
  }

  const binding: ModelMetadataBindingLike = {
    mode,
    sourceId:
      options.sourceId ??
      sourceModel.metadataBinding?.sourceId ??
      "aiohub-builtin",
    sourceRevision:
      options.sourceRevision ?? sourceModel.metadataBinding?.sourceRevision,
    appliedRuleIds:
      options.appliedRuleIds ?? sourceModel.metadataBinding?.appliedRuleIds,
    managedPaths: [...managedPaths].sort(),
    appliedAt: options.now ?? new Date().toISOString(),
    fingerprint: stableFingerprint({
      properties,
      ruleIds: options.appliedRuleIds ?? [],
    }),
  };
  model.metadataBinding = binding;

  return { model, changes, binding };
}

function readPath(target: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, segment) => {
    if (!value || typeof value !== "object") return undefined;
    return (value as Record<string, unknown>)[segment];
  }, target);
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  return stableFingerprint(left) === stableFingerprint(right);
}

/** Remove follow-source management for fields the user edited after materialization. */
export function detachModifiedMetadataPaths<TModel extends MaterializableModel>(
  baseline: TModel | undefined,
  editedModel: TModel
): TModel {
  const model = deepClone(editedModel);
  const binding = model.metadataBinding;
  if (!baseline || binding?.mode !== "followSource" || !binding.managedPaths) {
    return model;
  }

  const managedPaths = binding.managedPaths.filter((path) =>
    valuesEqual(readPath(baseline, path), readPath(model, path))
  );
  model.metadataBinding = { ...binding, managedPaths };
  return model;
}
