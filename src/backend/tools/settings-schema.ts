// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  isToolSettingValue,
  type ToolSettingField,
  type ToolSettingOptionValue,
} from "../../shared/runtime/tool-settings";
import type { ToolArguments } from "../../shared/runtime/tools";
import { assertJson, ToolRuntimeError } from "./types";

function validOptions(field: ToolSettingField) {
  const { options, type } = field;
  if (options === undefined) return true;
  if (
    field.secret ||
    !["string", "number", "integer", "array"].includes(type) ||
    !Array.isArray(options) ||
    !options.length
  )
    return false;
  const values = new Set<ToolSettingOptionValue>();
  for (const option of options) {
    if (
      !option ||
      typeof option.label !== "string" ||
      !option.label.trim() ||
      values.has(option.value) ||
      !(type === "array"
        ? typeof option.value === "string" || Number.isFinite(option.value)
        : isToolSettingValue({ name: field.name, type }, option.value))
    )
      return false;
    values.add(option.value);
  }
  return true;
}

export function validateSettingsFields(fields: ToolSettingField[]) {
  assertJson(fields);
  if (!Array.isArray(fields) || fields.length > 256)
    throw new ToolRuntimeError(
      "INVALID_SETTINGS_SCHEMA",
      "工具配置字段数量无效"
    );
  const names = new Set<string>();
  for (const field of fields) {
    if (
      !field ||
      typeof field !== "object" ||
      typeof field.name !== "string" ||
      !field.name ||
      field.name.length > 256 ||
      /[\x00-\x1f]/.test(field.name) ||
      ["__proto__", "constructor", "prototype"].includes(field.name) ||
      names.has(field.name) ||
      ![
        "string",
        "number",
        "integer",
        "boolean",
        "array",
        "object",
        "json",
      ].includes(field.type) ||
      (field.label !== undefined &&
        (typeof field.label !== "string" || field.label.length > 1024)) ||
      (field.description !== undefined &&
        (typeof field.description !== "string" ||
          field.description.length > 16384)) ||
      (field.secret !== undefined && typeof field.secret !== "boolean") ||
      !validOptions(field) ||
      (field.defaultValue !== undefined &&
        !isToolSettingValue(field, field.defaultValue))
    )
      throw new ToolRuntimeError(
        "INVALID_SETTINGS_SCHEMA",
        "工具配置字段格式或默认值无效"
      );
    names.add(field.name);
  }
}
/** Validate only declared fields, retaining saved unknown keys for schema evolution. */
export function validateToolSettings(
  fields: ToolSettingField[],
  values: ToolArguments,
  coerce = false
) {
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(values, field.name)) continue;
    let value = values[field.name];
    if (
      coerce &&
      typeof value === "string" &&
      field.type !== "string" &&
      field.type !== "json"
    ) {
      if (field.type === "boolean") {
        if (/^(true|false)$/i.test(value.trim()))
          value = value.trim().toLowerCase() === "true";
      } else if (field.type === "number" || field.type === "integer") {
        if (value.trim() && Number.isFinite(Number(value)))
          value = Number(value);
      } else {
        try {
          value = JSON.parse(value);
        } catch {
          /* The type check reports the field, never its value. */
        }
      }
    }
    if (!isToolSettingValue(field, value))
      throw new ToolRuntimeError(
        "INVALID_SETTINGS",
        "工具配置类型无效：" + (field.label || field.name)
      );
    values[field.name] = value;
  }
}
