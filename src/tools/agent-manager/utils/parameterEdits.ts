// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_CONTEXT_COMPRESSION_CONFIG,
  type LlmParameters,
} from "@/shared/chat/llm";
// 初始化参数逻辑：如果 enabledParameters 不存在，根据值是否为 undefined 智能推断
export const initLocalParams = (params: LlmParameters): LlmParameters => {
  const newParams: LlmParameters = JSON.parse(JSON.stringify(params));

  // 确保 contextCompression 有默认结构并补全缺失字段
  newParams.contextCompression = {
    ...DEFAULT_CONTEXT_COMPRESSION_CONFIG,
    ...(newParams.contextCompression || {}),
  };

  if (!newParams.enabledParameters) {
    // 获取所有非 undefined 的参数键作为启用的参数
    // 这样既兼容了旧数据（有值的参数保持启用），又满足了新需求（没值的高级参数默认关闭）
    const enabledKeys = (
      Object.keys(newParams) as Array<keyof LlmParameters>
    ).filter((key) => {
      if (key === "enabledParameters" || key === "custom") return false;
      return newParams[key] !== undefined;
    });

    newParams.enabledParameters = enabledKeys as Array<
      keyof Omit<LlmParameters, "custom">
    >;
  }

  return newParams;
};

type Key = Exclude<keyof LlmParameters, "enabledParameters">;
type Toggle = NonNullable<LlmParameters["enabledParameters"]>[number];
export interface ParameterEdit {
  fields: {
    key: Key;
    before?: LlmParameters[Key];
    after?: LlmParameters[Key];
  }[];
  enable: Toggle[];
  disable: Toggle[];
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export function parameterEdit(
  before: LlmParameters,
  after: LlmParameters
): ParameterEdit {
  const keys = new Set([
    ...Object.keys(before),
    ...Object.keys(after),
  ] as (keyof LlmParameters)[]);
  const was = before.enabledParameters ?? [],
    now = after.enabledParameters ?? [];
  return {
    fields: [...keys].flatMap((key) =>
      key === "enabledParameters" || same(before[key], after[key])
        ? []
        : [{ key, before: before[key], after: after[key] }]
    ),
    enable: now.filter((k) => !was.includes(k)),
    disable: was.filter((k) => !now.includes(k)),
  };
}
export function applyParameterEdit(
  current: LlmParameters,
  edit: ParameterEdit
): LlmParameters {
  const next = initLocalParams(current);
  for (const { key, before, after } of edit.fields) {
    if (!same(next[key], before) && !same(next[key], after))
      throw Error("该参数已在其他窗口更新，请核对后重新编辑");
    if (after === undefined) delete next[key];
    else Object.assign(next, { [key]: after });
  }
  const enabled = new Set(next.enabledParameters);
  for (const key of edit.disable) enabled.delete(key);
  for (const key of edit.enable) enabled.add(key);
  next.enabledParameters = [...enabled];
  return next;
}
