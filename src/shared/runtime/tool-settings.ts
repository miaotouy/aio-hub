// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue, ToolArguments } from "./tools";
export type ToolSettingType =
  "string" | "number" | "integer" | "boolean" | "array" | "object" | "json";
/** Data-only field metadata; labels/descriptions are always rendered as text. Names are literal keys. */
export interface ToolSettingField {
  name: string;
  type: ToolSettingType;
  label?: string;
  description?: string;
  defaultValue?: JsonValue;
  secret?: boolean;
}
export interface ToolSettingsSnapshot {
  toolId: string;
  revision: string;
  schemaRevision: string;
  fields: ToolSettingField[];
  settings: ToolArguments;
}
export interface ToolSettingsSave {
  toolId: string;
  expectedRevision: string;
  schemaRevision: string;
  settings: ToolArguments;
}
export function isToolSettingValue(
  field: ToolSettingField,
  value: unknown
): value is JsonValue {
  switch (field.type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return !!value && typeof value === "object" && !Array.isArray(value);
    case "json":
      return value !== undefined;
  }
}
