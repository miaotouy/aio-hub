// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  nextTick,
  provide,
  shallowRef,
  toRaw,
  watch,
  type Ref,
} from "vue";
import { cloneDeep, isEqual } from "lodash-es";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";
import type { AgentEditData, AgentAsset } from "@/shared/agents/types";
import type { AgentAvatarDraft } from "../../services/agentAvatarDraft";

type Fields = Record<string, unknown>;
type Draft = AgentEditData & Fields;
type Step = { before: Fields; after: Fields; label: string; group?: object };
type Pending = {
  key: string;
  name: string;
  kind: "add" | "remove";
  thumbnail?: { agentId: string; assetPath: string };
  revert: () => void | Promise<void>;
};
const identity = (asset: AgentAsset) => asset.entryId ?? asset.path;
const labels: Record<string, string> = {
  name: "名称",
  displayName: "显示名称",
  description: "简介",
  agentVersion: "配置版本",
  profileId: "模型",
  modelId: "模型",
  parameters: "模型参数",
  icon: "头像",
  avatarHistory: "历史头像",
  userProfileId: "用户档案",
  toolCallConfig: "工具权限",
  moduleConfig: "模块设置",
  assetGroups: "资产分组",
  assetCollection: "自动收藏",
  assetLibraries: "素材库授权",
  presetGroups: "预设分组",
  presetSources: "预设来源",
  greetings: "开局消息",
  defaultGreetingId: "默认开局消息",
  toolDisplay: "工具展示",
  displayPresetCount: "预设显示数量",
  tags: "标签",
  category: "分类",
  knowledgeAccess: "知识库权限",
  worldbookIds: "世界书",
  worldbookSettings: "世界书设置",
  virtualTimeConfig: "虚拟时间",
  variableConfig: "会话变量",
  regexConfig: "正则规则",
  visualGuideline: "视觉指引",
  streamEffect: "流式动效",
  extensionConfig: "扩展设置",
  subAgentConfig: "子智能体",
  quickActionSetIds: "快捷操作",
  interactionConfig: "交互设置",
  richTextStyleOptions: "富文本样式",
  llmThinkRules: "思考块规则",
  recallConfig: "记忆召回",
  recallSettings: "召回设置",
};
function describe(before: Fields, after: Fields) {
  if ("assets" in after) {
    const count =
      (after.assets as AgentAsset[]).length -
      (before.assets as AgentAsset[]).length;
    if (count)
      return `${count > 0 ? "添加" : "移除"} ${Math.abs(count)} 个资产`;
    return "assetGroups" in after ? "调整资产分组" : "编辑资产";
  }
  if ("presetMessages" in after) {
    const old = before.presetMessages as AgentEditData["presetMessages"];
    const messages = after.presetMessages as AgentEditData["presetMessages"];
    const byId = new Map(old?.map((m) => [m.id, m]));
    const changed = messages?.filter(
      (m) => (!m.type || m.type === "message") && !isEqual(m, byId.get(m.id))
    );
    if (changed?.length === 1 && changed[0].name)
      return `编辑预设「${changed[0].name}」`;
    return "调整预设消息";
  }
  return `修改${labels[Object.keys(after)[0]] ?? "角色设置"}`;
}

/** One history per open role. The reactive form stays mounted; replay replaces only fields touched by the action. */
export function useAgentEditorHistory(
  form: Draft,
  busy: Ref<boolean>,
  avatars: Ref<AgentAvatarDraft | undefined>
) {
  const past = shallowRef<Step[]>([]),
    future = shallowRef<Step[]>([]);
  const original = shallowRef<Fields>();
  let previous: Fields = {};
  let group: { target?: EventTarget } | undefined;

  function reset(active = true) {
    past.value = [];
    future.value = [];
    group = undefined;
    previous = active ? cloneDeep(toRaw(form)) : {};
    original.value = active ? { ...previous } : undefined;
  }
  function acceptAssets(assets: AgentAsset[]) {
    if (!original.value) return;
    previous.assets = cloneDeep(assets);
    original.value = { ...original.value, assets: previous.assets };
    // A collection refresh can arrive after undo. Never replay an older list over the new one.
    const independent = (step: Step) => !("assets" in step.after);
    past.value = past.value.filter(independent);
    future.value = future.value.filter(independent);
  }
  const skip = new Set(["id", "shortId", "repositoryRevision", "modelCombo"]);
  const dirty = () =>
    !!original.value &&
    Object.keys(form).some(
      (k) => !skip.has(k) && !isEqual(toRaw(form[k]), original.value![k])
    );
  function record() {
    if (!original.value || busy.value) return;
    const before: Fields = {},
      after: Fields = {};
    for (const key of Object.keys(form)) {
      if (skip.has(key) || isEqual(previous[key], toRaw(form[key]))) continue;
      before[key] = previous[key];
      after[key] = previous[key] = cloneDeep(toRaw(form[key]));
    }
    if (!Object.keys(after).length) return;
    const last = past.value.at(-1);
    const join =
      group &&
      last?.group === group &&
      isEqual(Object.keys(after), Object.keys(last.after));
    const first = join ? last.before : before;
    const list = join ? past.value.slice(0, -1) : [...past.value];
    if (!isEqual(first, after))
      list.push({ before: first, after, label: describe(first, after), group });
    past.value = list;
    future.value = [];
  }
  watch(form, record, { deep: true, flush: "post" });
  function input(event: Event) {
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        !["radio", "checkbox", "button", "file"].includes(target.type))
    ) {
      if (group?.target !== target) group = { target };
    }
  }
  function endInput() {
    group = undefined;
  }
  function pointer(event: PointerEvent) {
    endInput();
    if (event.target instanceof Element && event.target.closest(".el-slider")) {
      group = {};
      window.addEventListener("pointerup", () => void nextTick(endInput), {
        once: true,
      });
    }
  }
  async function replay(undo: boolean) {
    if (busy.value) return;
    endInput();
    const from = undo ? past : future,
      to = undo ? future : past;
    const step = from.value.at(-1);
    if (!step) return;
    const next = undo ? step.before : step.after;
    const collection = next.assetCollection as AgentEditData["assetCollection"];
    if (
      "assetGroups" in next &&
      collection?.enabled &&
      !form.assetCollection?.enabled
    ) {
      try {
        await ElMessageBox.confirm(
          "恢复分组也会重新开启该分组的自动收藏。",
          "恢复分组",
          {
            confirmButtonText: "恢复并开启",
            cancelButtonText: "取消",
            lockScroll: false,
          }
        );
      } catch {
        return;
      }
      if (from.value.at(-1) !== step || busy.value) return;
    }
    from.value = from.value.slice(0, -1);
    to.value = [...to.value, step];
    Object.assign(previous, next);
    Object.assign(form, cloneDeep(next));
    if ("profileId" in next || "modelId" in next)
      form.modelCombo =
        form.profileId && form.modelId
          ? `${form.profileId}:${form.modelId}`
          : "";
  }
  function keydown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.isComposing
    )
      return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        "input,textarea,[contenteditable=true],.monaco-editor"
      )
    )
      return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    event.preventDefault();
    event.stopPropagation();
    void replay(key === "z" && !event.shiftKey);
  }
  async function confirmRemoval(assets: AgentAsset[]) {
    const ids = new Set(assets.map((a) => a.id));
    const affected =
      form.presetMessages?.filter((m) =>
        m.presetAttachments?.some(
          (a) => a.binding === undefined && ids.has(a.assetId)
        )
      ) ?? [];
    if (!affected.length) return true;
    const names = affected
      .map((m) => m.name || `第 ${form.presetMessages!.indexOf(m) + 1} 条`)
      .join("、");
    try {
      await ElMessageBox.confirm(
        `预设消息「${names}」用到了这些资产。一起移除对应附件？`,
        "移除资产",
        {
          type: "warning",
          confirmButtonText: "一起移除",
          cancelButtonText: "保留资产",
          lockScroll: false,
        }
      );
      return true;
    } catch {
      return false;
    }
  }
  provide("agent-confirm-asset-removal", confirmRemoval);
  // Called by the asset manager after confirmation, and by the pending list when cancelling an addition.
  function updateAssets(assets: AgentAsset[]) {
    const handles = new Map(assets.map((a) => [identity(a), a.id]));
    const changes = new Map<string, string | undefined>();
    for (const asset of form.assets ?? []) {
      const handle = handles.get(identity(asset));
      if (handle !== asset.id) changes.set(asset.id, handle);
    }
    if (changes.size)
      for (const message of form.presetMessages ?? []) {
        if (
          !message.presetAttachments?.some(
            (ref) => ref.binding === undefined && changes.has(ref.assetId)
          )
        )
          continue;
        const updated = message.presetAttachments.flatMap((ref) => {
          if (ref.binding !== undefined || !changes.has(ref.assetId))
            return [ref];
          const assetId = changes.get(ref.assetId);
          return assetId ? [{ ...ref, assetId }] : [];
        });
        if (updated.length) message.presetAttachments = updated;
        else delete message.presetAttachments;
      }
    form.assets = assets;
  }
  provide("agent-update-assets", updateAssets);
  function thumbnail(asset: AgentAsset) {
    const assetPath =
      asset.thumbnailPath || (asset.type === "image" ? asset.path : undefined);
    return assetPath && !assetPath.startsWith("/")
      ? { agentId: String(form.id), assetPath }
      : undefined;
  }
  // Restore only this file and its removed preset references; retain later changes to the message.
  function restore(item: AgentAsset, originalIndex: number) {
    const key = identity(item);
    const step = past.value
      .slice()
      .reverse()
      .find(({ before, after }) => {
        const old = before.assets as AgentAsset[] | undefined;
        return (
          old?.some((a) => identity(a) === key) &&
          !(after.assets as AgentAsset[]).some((a) => identity(a) === key)
        );
      });
    const prior = step?.before as AgentEditData | undefined;
    const index =
      prior?.assets?.findIndex((a) => identity(a) === key) ?? originalIndex;
    const asset = cloneDeep(prior?.assets?.[index] ?? item);
    const current = form.assets!;
    if (current.some((a) => a.id === asset.id)) {
      customMessage.warning(`请先改名或撤回同名资产「${asset.id}」`);
      return;
    }
    if (
      asset.group &&
      asset.group !== "default" &&
      !form.assetGroups?.some((g) => g.id === asset.group)
    )
      asset.group = "default";
    current.splice(index, 0, asset);
    for (const old of prior?.presetMessages ?? []) {
      const refs = old.presetAttachments;
      if (
        !refs?.some(
          (ref) => ref.binding === undefined && ref.assetId === asset.id
        )
      )
        continue;
      const message = form.presetMessages?.find((m) => m.id === old.id);
      if (
        !message ||
        message.presetAttachments?.some(
          (ref) => ref.binding === undefined && ref.assetId === asset.id
        )
      )
        continue;
      const restored = (message.presetAttachments ??= []);
      refs.forEach((ref, i) => {
        if (ref.binding === undefined && ref.assetId === asset.id)
          restored.splice(i, 0, cloneDeep(ref));
      });
    }
  }
  const pending = computed<Pending[]>(() => {
    if (!original.value) return [];
    const initial = original.value.assets as AgentAsset[];
    const current = form.assets ?? [];
    const oldKeys = new Set(initial.map(identity)),
      newKeys = new Set(current.map(identity));
    const changes: Pending[] = [];
    for (const item of current) {
      const key = identity(item);
      if (!oldKeys.has(key))
        changes.push({
          key,
          name: item.filename,
          kind: "add",
          thumbnail: thumbnail(item),
          async revert() {
            if (await confirmRemoval([item]))
              updateAssets(
                (form.assets ?? []).filter((a) => identity(a) !== key)
              );
          },
        });
    }
    initial.forEach((item, index) => {
      const key = identity(item);
      if (newKeys.has(key)) return;
      changes.push({
        key,
        name: item.filename,
        kind: "remove",
        thumbnail: thumbnail(item),
        revert: () => restore(item, index),
      });
    });
    return [...changes, ...(avatars.value?.pending(form) ?? [])];
  });
  const controls: AgentHistoryControls = {
    busy,
    pending,
    undoLabel: computed(() => past.value.at(-1)?.label),
    redoLabel: computed(() => future.value.at(-1)?.label),
    replay,
    keydown,
  };
  provide("agent-editor-history", controls);
  return {
    reset,
    dirty,
    initial: () => original.value as AgentEditData,
    acceptAssets,
    input,
    endInput,
    pointer,
    keydown,
  };
}
export type AgentHistoryControls = {
  busy: Ref<boolean>;
  pending: Ref<Pending[]>;
  undoLabel: Ref<string | undefined>;
  redoLabel: Ref<string | undefined>;
  replay: (undo: boolean) => Promise<void>;
  keydown: (event: KeyboardEvent) => void;
};
