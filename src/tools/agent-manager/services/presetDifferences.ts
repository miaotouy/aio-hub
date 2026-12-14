// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isEqual } from "lodash-es";
import type { AgentBaseConfig, ChatAgent } from "@/shared/agents/types";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { CONTEXT_ANCHORS, isPresetSourceAnchor } from "@/shared/chat/anchors";
import { presetMessageText } from "@/shared/chat/preset-content";
import { presetToolConditions } from "@/shared/chat/tool-delivery";
import {
  presetOrigin,
  presetUpdateBlocker,
  type VersionedPreset,
} from "./presetUpdates";

const sourceName = (id?: string) =>
  CONTEXT_ANCHORS.find((a) => a.id === id)?.name;
const roles = { system: "系统", assistant: "助手", user: "用户", tool: "工具" };
export interface PresetSide {
  name: string;
  text: string;
  caption: string;
  index: number;
}
export interface PresetChange {
  current?: PresetSide;
  next?: PresetSide;
  changes: string[];
  action?: "添加" | "替换";
  hint?: string;
  enabledChange?: boolean;
}

export function instructionSide(
  config: AgentBaseConfig,
  m: ChatMessageNode,
  index: number
): PresetSide {
  const group = config.presetGroups?.find((g) => g.id === m.groupId);
  const strategy = m.injectionStrategy;
  const anchor = sourceName(strategy?.anchorTarget);
  const text = presetMessageText(m);
  return {
    index,
    text,
    name:
      m.name ||
      sourceName(m.type) ||
      text.trim().split("\n")[0].slice(0, 32) ||
      `指令 ${index + 1}`,
    caption: [
      roles[m.role],
      group?.name,
      group?.enabled === false && "分组已停用",
      m.isEnabled === false && "已停用",
      sourceName(m.type) !== m.name && sourceName(m.type),
      anchor &&
        `${anchor}${strategy?.anchorPosition === "after" ? "后" : "前"}`,
      m.toolCondition && presetToolConditions[m.toolCondition],
      strategy?.order != null && `顺序 ${strategy.order}`,
      strategy?.depth != null && `深度 ${strategy.depth}`,
      m.modelMatch?.enabled && "按模型启用",
      m.roleSwitchMatch?.enabled && "按模型切换角色",
      m.presetComposition && "组合消息",
      m.presetAttachments?.length && `附件 ${m.presetAttachments.length} 个`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

// Template IDs are regenerated on creation. Match only unique pairs, never by list position.
function pair<T>(
  current: T[],
  next: T[],
  keys: ((item: T) => string | undefined)[]
) {
  const pairs = new Map<number, number>();
  const used = new Set<number>();
  const conflicts = new Set<number>();
  for (const key of keys) {
    const left = current.map(key),
      right = next.map(key);
    right.forEach((value, j) => {
      if (!value || pairs.has(j)) return;
      const i = left.indexOf(value);
      if (
        right.lastIndexOf(value) !== right.indexOf(value) ||
        (i >= 0 && (i !== left.lastIndexOf(value) || used.has(i)))
      ) {
        conflicts.add(j);
      } else if (i >= 0) {
        pairs.set(j, i);
        used.add(i);
      }
    });
  }
  return { pairs, used, conflicts };
}

function fieldChanges(a: ChatMessageNode, b: ChatMessageNode) {
  const labels: string[] = [];
  if (a.name !== b.name) labels.push("名称");
  if (presetMessageText(a) !== presetMessageText(b)) labels.push("正文");
  if (!isEqual(a.presetComposition, b.presetComposition))
    labels.push("组合内容");
  if ((a.type || "message") !== (b.type || "message")) labels.push("来源");
  if (a.role !== b.role) labels.push("角色");
  if (!isEqual(a.injectionStrategy, b.injectionStrategy))
    labels.push("注入位置");
  if (
    !isEqual(a.modelMatch, b.modelMatch) ||
    !isEqual(a.roleSwitchMatch, b.roleSwitchMatch)
  )
    labels.push("模型条件");
  if (
    a.toolCondition !== b.toolCondition ||
    !!a.turnScopedSystem !== !!b.turnScopedSystem
  )
    labels.push("生效条件");
  return labels;
}

function orderChanged(pairs: Map<number, number>, j: number, i: number) {
  return [...pairs].some(
    ([other, previous]) => (other - j) * (previous - i) < 0
  );
}

export function instructionChanges(
  agent: AgentBaseConfig,
  template: AgentBaseConfig
): PresetChange[] {
  const current = agent.presetMessages ?? [],
    next = template.presetMessages ?? [];
  const { pairs, used, conflicts } = pair(current, next, [
    (m) => (m.type && m.type !== "message" ? m.type : undefined),
    (m) => m.name?.trim(),
  ]);
  const rows = next.map((m, j): PresetChange => {
    const target = instructionSide(template, m, j);
    const i = pairs.get(j);
    const before = i === undefined ? undefined : current[i];
    const row: PresetChange = { next: target, changes: [] };
    if (before && i !== undefined) {
      row.current = instructionSide(agent, before, i);
      row.changes = fieldChanges(before, m);
      if (row.changes.length) row.action = "替换";
      if ((before.isEnabled !== false) !== (m.isEnabled !== false)) {
        row.enabledChange = m.isEnabled !== false;
        row.changes.push("启停状态");
      }
      if (before.groupId !== m.groupId) row.changes.push("分组");
      if (!isEqual(before.presetAttachments ?? [], m.presetAttachments ?? []))
        row.changes.push("附件");
      if (orderChanged(pairs, j, i)) row.changes.push("顺序");
      if (
        row.action &&
        (before.isEnabled === false || row.enabledChange === false)
      )
        row.hint = before.isEnabled === false ? "替换后仍停用" : "替换后仍启用";
      else if (!row.action && row.changes.length) row.hint = "整组更新时替换";
    } else if (
      conflicts.has(j) ||
      (!m.name && (!m.type || m.type === "message"))
    ) {
      row.changes.push("无法唯一匹配");
      row.hint = "请在编辑器中核对";
    } else {
      row.changes.push("新增");
      row.action = "添加";
    }
    if (
      row.action &&
      (m.groupId ||
        m.parentId ||
        m.childrenIds?.length ||
        m.presetAttachments?.length)
    ) {
      row.action = undefined;
      row.hint = "含关联内容，请整组更新";
    }
    return row;
  });
  current.forEach((m, i) => {
    if (!used.has(i))
      rows.push({
        current: instructionSide(agent, m, i),
        changes: ["仅当前角色"],
      });
  });
  const settings = (config: AgentBaseConfig) =>
    [
      `注入来源：${config.presetSources?.map((id) => sourceName(id) || "自定义来源").join("、") || "无"}`,
      `分组：${config.presetGroups?.map((g) => `${g.name}（${g.selectionMode === "radio" ? "单选" : "多选"}${g.enabled ? "" : "，已停用"}）`).join("、") || "无"}`,
      `聊天中显示 ${config.displayPresetCount ?? 0} 条预设消息`,
    ].join("\n");
  if (
    !isEqual(agent.presetSources ?? [], template.presetSources ?? []) ||
    !isEqual(agent.presetGroups ?? [], template.presetGroups ?? []) ||
    (agent.displayPresetCount ?? 0) !== (template.displayPresetCount ?? 0)
  ) {
    const configSide = (config: AgentBaseConfig) => ({
      name: "指令组设置",
      caption: "",
      index: -1,
      text: settings(config),
    });
    rows.push({
      current: configSide(agent),
      next: configSide(template),
      changes: ["设置"],
      hint: "整组更新时替换",
    });
  }
  return rows;
}

export function greetingChanges(
  agent: AgentBaseConfig,
  template: AgentBaseConfig
): PresetChange[] {
  const current = agent.greetings ?? [],
    next = template.greetings ?? [];
  const { pairs, used } = pair(current, next, [(g) => g.id, (g) => g.name]);
  const describe = (config: AgentBaseConfig, i: number) => {
    const list = config.greetings!;
    const g = list[i];
    const active =
      (list.find((x) => x.id === config.defaultGreetingId) ?? list[0]) === g;
    return {
      index: i,
      name: g.name || `开局 ${i + 1}`,
      text: g.content,
      caption: roles[g.role] + (active ? " · 默认开局" : ""),
    };
  };
  const rows = next.map((g, j): PresetChange => {
    const i = pairs.get(j),
      after = describe(template, j);
    if (i === undefined) return { next: after, changes: ["新增"] };
    const before = describe(agent, i);
    const changes: string[] = [];
    if (before.text !== after.text) changes.push("正文");
    if (before.name !== after.name) changes.push("名称");
    if (before.caption !== after.caption) changes.push("角色或默认选择");
    if (!isEqual(current[i].attachments ?? [], g.attachments ?? []))
      changes.push("附件");
    if (orderChanged(pairs, j, i)) changes.push("顺序");
    return { current: before, next: after, changes };
  });
  current.forEach((_, i) => {
    if (!used.has(i))
      rows.push({ current: describe(agent, i), changes: ["仅当前角色"] });
  });
  return rows;
}

/** Replace the instruction itself, keeping the user's identity, group, switch and attachments. */
export function adoptInstructions(
  agent: ChatAgent,
  template: VersionedPreset,
  selected: readonly number[]
): Partial<ChatAgent> {
  const blocker = presetUpdateBlocker(agent, template);
  if (blocker) throw new Error(blocker);
  const rows = instructionChanges(agent, template);
  if (!selected.length || selected.some((j) => !rows[j]?.action))
    throw new Error("请选择可采纳的指令");
  const messages = [...(agent.presetMessages ?? [])];
  const sources = new Set(agent.presetSources);
  const originalSourceCount = sources.size;
  const positions = rows.map(
    (row) => row.current && messages[row.current.index]
  );
  template.presetMessages.forEach((source, j) => {
    if (!selected.includes(j)) return;
    const previous = positions[j];
    const m: ChatMessageNode = JSON.parse(JSON.stringify(source));
    if (
      isPresetSourceAnchor(m.type) &&
      template.presetSources?.includes(m.type)
    )
      sources.add(m.type);
    if (previous) {
      const replace = {
        ...previous,
        name: m.name,
        type: m.type,
        role: m.role,
        content: m.content,
        presetComposition: m.presetComposition,
        injectionStrategy: m.injectionStrategy,
        modelMatch: m.modelMatch,
        roleSwitchMatch: m.roleSwitchMatch,
        toolCondition: m.toolCondition,
        turnScopedSystem: m.turnScopedSystem,
      };
      messages[messages.indexOf(previous)] = replace;
      positions[j] = replace;
    } else {
      m.id = `preset-${crypto.randomUUID()}`;
      m.timestamp = new Date().toISOString();
      m.isEnabled ??= true;
      // Insert by the nearest known template neighbor without reordering any local messages.
      const right = positions
        .slice(j + 1, template.presetMessages.length)
        .find(Boolean);
      const left = positions.slice(0, j).reverse().find(Boolean);
      messages.splice(
        right
          ? messages.indexOf(right)
          : left
            ? messages.indexOf(left) + 1
            : messages.length,
        0,
        m
      );
      positions[j] = m;
    }
  });
  return {
    presetMessages: messages,
    presetOrigin: presetOrigin(template),
    ...(sources.size !== originalSourceCount
      ? { presetSources: [...sources] }
      : {}),
  };
}
