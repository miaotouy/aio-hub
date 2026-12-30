<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch, defineAsyncComponent } from "vue";
import { cloneDeep } from "lodash-es";
import { ElMessageBox } from "element-plus";
import {
  Plus,
  Copy,
  Trash2,
  Eye,
  EyeOff,
  ArrowUp,
  ArrowDown,
  Sun,
  Moon,
  PanelLeft,
  PanelRight,
  Undo2,
  Redo2,
  RotateCcw,
} from "lucide-vue-next";
import {
  type RailMode,
  shellPalettes,
  type ShellPalette,
} from "@/shared/windowShell";
import {
  BUILTIN_WALLPAPER_GROUPS,
  builtinByUrl,
} from "@/utils/builtinWallpapers";
import { useTheme } from "@/composables/useTheme";
import { open } from "@/platform/native/dialog";
import { invoke } from "@/platform/native/core";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useLibraryCatalogCache } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { PUBLIC_LIBRARY } from "@/shared/agents/library";
import {
  buildAgentAssetRef,
  buildLibraryAssetRef,
} from "@/shared/agents/asset-refs";
import {
  slots,
  conditions,
  activities,
  interactions,
  type Activity,
  type Interaction,
  type Condition,
  type AppearanceBook,
  type AppearanceProfile,
  type AppearanceWallpaper,
  type LayerPatch,
  type Layer,
  type Placement,
  type SlotId,
  type ThemeOption,
} from "@/shared/chat/appearance";
import { compileAppearance, defaultProfile, type LayerIR } from "./compile";
import { builtinProfiles, builtinImages, snowOwlRef } from "./presets";
import type { AssetOwner } from "./session";
import AppearancePreview from "./AppearancePreview.vue";
import LayerInspector from "./LayerInspector.vue";
const MarkdownStyleEditor = defineAsyncComponent(
  () =>
    import("@/tools/rich-text-renderer/components/style-editor/MarkdownStyleEditor.vue")
);
const RichCodeEditor = defineAsyncComponent(
  () => import("@/components/common/RichCodeEditor.vue")
);
const props = defineProps<{
  agent?: AssetOwner;
  library?: AppearanceBook;
}>();
const model = defineModel<AppearanceBook>({ required: true });
const emit = defineEmits<{ assets: [] }>();
const errorHandler = createModuleErrorHandler("AppearanceEditor");
const { isDark } = useTheme();
const dark = ref(isDark.value),
  windowWidth = ref(1280),
  activity = ref<Activity>("idle");
const previewInteractions = ref<Interaction[]>([]);
const rail = ref<RailMode>("icons");
const showNav = ref(false);
const compact = computed(() => windowWidth.value === 600);
const showPane = ref(false);
const frameWidth = ref(0);
const tab = ref<"layers" | "avatars" | "markdown" | "css" | "common">("layers");
const variant = ref<Condition | "">("");
const selection = ref("");
const baseOptions = computed(() => [
  ...builtinProfiles,
  ...(props.library?.profiles ?? []),
]);
const available = computed(() =>
  props.agent
    ? model.value.profiles
    : [...builtinProfiles, ...model.value.profiles]
);
const profile = computed(() =>
  available.value.find((p) => p.id === model.value.activeId)
);
const builtin = computed(
  () =>
    !props.agent && builtinProfiles.some((p) => p.id === model.value.activeId)
);
const ir = computed(() =>
  compileAppearance(
    props.library ?? model.value,
    builtinProfiles,
    props.agent ? model.value : undefined
  )
);
const chosen = computed(
  () =>
    ir.value.layers.find((i) => i.key === selection.value) ??
    ir.value.layers.at(-1)
);
const selectedKey = computed(() => chosen.value?.key ?? "");
const target = computed(() =>
  [model.value.activeId, variant.value, profile.value?.base].join("/")
);
const selectedOverride = computed(() => props.agent && chosen.value?.inherited);
const layers = computed(() => [...ir.value.layers].reverse());
const catalogs = useLibraryCatalogCache();
const selectedLibrary = ref("");
const libraryOptions = ref<Awaited<ReturnType<typeof catalogs.owners>>>([]);
const externalImages = ref<
  {
    value: string;
    label: string;
    binding?: AppearanceWallpaper["binding"];
  }[]
>([]);
watch(
  [
    selectedLibrary,
    catalogs.revision,
    () => props.agent?.id,
    () => profile.value?.wallpaper?.binding?.agentId,
    () =>
      JSON.stringify(model.value)
        .match(/aio-asset:\/\/[a-z0-9]{8}\//g)
        ?.join(","),
  ],
  async ([selected, , , boundOwner, refs], _, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    const owners = (await catalogs.owners()).filter(
      (o) => o.id !== props.agent?.id
    );
    if (!current) return;
    libraryOptions.value = owners;
    const data = await Promise.all(
      owners
        .filter(
          (o) =>
            o.id === selected ||
            o.id === boundOwner ||
            (!selected && !props.agent && o.id === PUBLIC_LIBRARY) ||
            (o.shortId && refs?.includes("//" + o.shortId + "/"))
        )
        .map((o) => catalogs.catalog(o.id))
    );
    if (!current) return;
    externalImages.value = data.flatMap((lib) =>
      lib?.shortId
        ? (lib.assets ?? [])
            .filter((a) => a.type === "image")
            .map((a) => ({
              value: buildLibraryAssetRef(a, lib, lib.shortId),
              binding: a.entryId
                ? { agentId: lib.id, entryId: a.entryId }
                : undefined,
              label: [lib.displayName || lib.name, a.group, a.id]
                .filter(Boolean)
                .join(" / "),
            }))
        : []
    );
  },
  { immediate: true }
);
const sourceOptions = computed(() => {
  const agent = props.agent;
  const items = (agent?.assets ?? [])
    .filter((a) => a.type === "image")
    .map((a) => ({
      value: buildAgentAssetRef(a, agent!),
      label: [
        agent?.assetGroups?.find((g) => g.id === a.group)?.displayName,
        a.id,
      ]
        .filter(Boolean)
        .join(" / "),
    }));
  items.push(...externalImages.value);
  for (const [value, image] of Object.entries(builtinImages))
    items.push({ value, label: image.label });
  const profiles = [
    ...model.value.profiles,
    ...(props.library?.profiles ?? []),
  ];
  for (const p of profiles) {
    const value = p.wallpaper?.source;
    if (
      typeof value === "string" &&
      value.startsWith("preset://local/") &&
      !items.some((i) => i.value === value)
    )
      items.push({ value, label: p.name + " · 本地壁纸" });
  }
  const localLayers = profiles.flatMap((p) => p.layers);
  for (const layer of localLayers) {
    for (const src of [
      layer.source,
      ...Object.values(layer.variants ?? {}).map((v) => v?.source),
    ]) {
      if (
        typeof src === "string" &&
        src.startsWith("preset://local/") &&
        !items.some((i) => i.value === src)
      )
        items.push({ value: src, label: layer.name + " · 本地图片" });
    }
  }
  return items;
});
const wallpaperSource = computed(() => {
  const wallpaper = profile.value?.wallpaper;
  const binding = wallpaper?.binding;
  if (!binding) return wallpaper?.source ?? (props.agent ? "" : "global");
  return (
    externalImages.value.find(
      (image) =>
        image.binding?.agentId === binding.agentId &&
        image.binding.entryId === binding.entryId
    )?.value ?? "missing"
  );
});
const wallpaperImages = computed(() =>
  sourceOptions.value.filter((i) => !Object.hasOwn(builtinImages, i.value))
);
const isImageWallpaper = (source: string) =>
  !["global", "solid", "snow"].includes(source);
const customWallpaper = computed(() => isImageWallpaper(wallpaperSource.value));
function setWallpaper(source: string) {
  const opacity = ir.value.wallpaper.opacity;
  const binding = externalImages.value.find(
    (item) => item.value === source
  )?.binding;
  update((p) => {
    if (!source) delete p.wallpaper;
    else
      p.wallpaper = {
        source,
        ...(binding ? { binding: { ...binding } } : {}),
        ...(isImageWallpaper(source) && opacity !== undefined
          ? { opacity }
          : {}),
      };
  });
}
function setWallpaperOpacity(opacity: number) {
  update((p) => {
    if (p.wallpaper) p.wallpaper.opacity = opacity;
  });
}
let forkedId: string | undefined;
watch(
  () => model.value.activeId,
  (id) => {
    if (id === forkedId) {
      forkedId = undefined;
      return;
    }
    selection.value = "";
    variant.value = "";
    if (!profile.value && tab.value !== "markdown") tab.value = "layers";
  },
  { flush: "sync" }
);
function pick(key: string) {
  if (key !== selectedKey.value) variant.value = "";
  selection.value = key;
  tab.value = "layers";
}
const history = ref<AppearanceBook[]>([]),
  future = ref<AppearanceBook[]>([]);
function commit(next: AppearanceBook) {
  // 角色编辑器已有统一的撤销栈。全局页每次拖动松手只会提交一次。
  if (!props.agent) {
    history.value = [...history.value.slice(-39), model.value];
    future.value = [];
  }
  model.value = next;
}
function undo(redo = false) {
  const from = redo ? future : history,
    to = redo ? history : future;
  const next = from.value.pop();
  if (next) {
    to.value.push(model.value);
    model.value = next;
  }
}
function update(fn: (p: AppearanceProfile) => void) {
  const next = cloneDeep(model.value);
  let p = next.profiles.find((x) => x.id === next.activeId);
  if (!p) {
    p = cloneDeep(profile.value ?? { ...defaultProfile(), name: "自定义" });
    p.id = crypto.randomUUID();
    if (profile.value) p.name += " · 副本";
    next.profiles.push(p);
    next.activeId = p.id;
    forkedId = p.id;
    if (chosen.value)
      selection.value = `preset:${p.id}:${chosen.value.layer.id}`;
  }
  fn(p);
  commit(next);
  return p;
}
const avatarStates = { ...activities, ...interactions };
const avatarState = ref<Activity | Interaction>("tool");
function previewAvatar(state: Activity | Interaction) {
  avatarState.value = state;
  if (Object.hasOwn(activities, state)) {
    activity.value = state as Activity;
    previewInteractions.value = [];
  } else {
    previewInteractions.value = [state as Interaction];
  }
}
function changeAvatar(target: "topbar" | "message", event: Event) {
  const source = (event.target as HTMLSelectElement).value;
  update((p) => {
    const variants = ((p.avatars ??= {})[target] ??= {});
    if (source) variants[avatarState.value] = source;
    else delete variants[avatarState.value];
  });
  previewAvatar(avatarState.value);
}
function changeShell(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  update((p) => {
    if (!value) delete p.shell;
    else p.shell = value as ShellPalette | "desktop";
  });
}
function select(id: string) {
  commit({ ...model.value, activeId: id });
}
function create(copy = false) {
  const p =
    copy && profile.value
      ? cloneDeep(profile.value)
      : { ...defaultProfile(), name: props.agent ? "新方案" : "新预设" };
  if (copy) p.name += " · 副本";
  p.id = crypto.randomUUID();
  commit({
    ...model.value,
    activeId: p.id,
    profiles: [...model.value.profiles, p],
  });
}
async function removeProfile() {
  const p = profile.value;
  if (!p || builtin.value) return;
  const confirmed = await ElMessageBox.confirm(
    `删除「${p.name}」？`,
    "删除外观",
    {
      lockScroll: false,
      confirmButtonText: "删除",
      cancelButtonText: "取消",
      type: "warning",
    }
  ).then(
    () => true,
    () => false
  );
  if (!confirmed) return;
  const profiles = model.value.profiles.filter((x) => x.id !== p.id);
  if (props.agent && !profiles.length) profiles.push(defaultProfile());
  commit({ ...model.value, activeId: profiles[0]?.id ?? "none", profiles });
}
const addSlot = ref<SlotId>("area.background");
function addLayer() {
  const id = crypto.randomUUID();
  const slot = addSlot.value;
  const src = props.agent?.assets?.some((asset) => asset.type === "image")
    ? sourceOptions.value[0]
    : undefined;
  const edge = slot === "input.top";
  const layer: Layer = {
    id,
    name: src?.label || "装饰",
    slot,
    source: src?.value,
    align: edge ? "center" : "right",
    vertical: slot.endsWith(".top") ? "top" : "bottom",
    width: edge ? "75px" : "40%",
    height: edge ? "58px" : "80%",
    insetY: edge ? "-36px" : "0px",
  };
  if (slot === "shell.rail.bottom") {
    Object.assign(layer, {
      name: src?.label ?? builtinImages[snowOwlRef].label,
      source: src?.value ?? snowOwlRef,
      align: "center",
      width: "100%",
      height: "100%",
      extent: 80,
    });
  }
  const p = update((doc) => doc.layers.push(layer));
  pick(`${props.agent ? "agent" : "preset"}:${p.id}:${id}`);
}
function changeLayer(item: LayerIR, fn: (patch: LayerPatch) => void) {
  const p = update((doc) => {
    if (props.agent && item.inherited) {
      const overrides = ((doc.byPreset ??= {})[item.owner] ??= {});
      fn(((overrides.layers ??= {})[item.layer.id] ??= {}));
    } else {
      const layer = doc.layers.find((l) => l.id === item.layer.id);
      if (layer) fn(layer);
    }
  });
  if (!props.agent) selection.value = `preset:${p.id}:${item.layer.id}`;
}
function adjust(key: string, patch: Partial<Placement>) {
  const item = ir.value.layers.find((i) => i.key === key);
  if (!item) return;
  const state = variant.value;
  changeLayer(item, (target) => {
    if (state) Object.assign(((target.variants ??= {})[state] ??= {}), patch);
    else Object.assign(target, patch);
  });
}
function clearPatch(key?: keyof Placement) {
  const item = chosen.value;
  if (!item) return;
  changeLayer(item, (target) => {
    const v = variant.value;
    if (v) {
      if (target.variants) {
        if (key) delete target.variants[v]?.[key];
        else delete target.variants[v];
      }
    } else if (key) delete target[key];
    else if (selectedOverride.value)
      for (const k of Object.keys(target)) delete target[k as keyof LayerPatch];
    else {
      target.dx = 0;
      target.dy = 0;
    }
  });
}
function reorder(by: number) {
  const item = chosen.value;
  if (!item) return;
  update((p) => {
    const i = p.layers.findIndex((l) => l.id === item.layer.id);
    if (i < 0) return;
    const [l] = p.layers.splice(i, 1);
    if (by) p.layers.splice(i + by, 0, l);
  });
}
function changeVariant(next: Condition | "") {
  variant.value = next;
  if (next === "light" || next === "dark") dark.value = next === "dark";
  else if (next === "narrow" && frameWidth.value > 600) windowWidth.value = 600;
  else if (next === "railCollapsed") rail.value = "icons";
  else if (next && next in activities) activity.value = next as Activity;
  else if (next && Object.hasOwn(interactions, next)) {
    const state = next as Interaction;
    if (!previewInteractions.value.includes(state))
      previewInteractions.value.push(state);
  } else if (!next) {
    activity.value = "idle";
    if (isRail.value) rail.value = "expanded";
    if (compact.value) windowWidth.value = 1280;
    dark.value = isDark.value;
  }
}
const groups = computed(() =>
  [ir.value.base, ir.value.profile].filter(
    (p): p is AppearanceProfile => !!p?.options?.length
  )
);
function setOption(
  group: AppearanceProfile,
  option: ThemeOption,
  value?: number | string | boolean
) {
  const inherited = props.agent && group === ir.value.base;
  update((p) => {
    const source = inherited ? ((p.byPreset ??= {})[group.id] ??= {}) : p;
    const values = (source.values ??= {});
    if (value === undefined) delete values[option.id];
    else values[option.id] = value;
  });
}
function optionValue(group: AppearanceProfile, option: ThemeOption) {
  return (
    (props.agent && group === ir.value.base
      ? profile.value?.byPreset?.[group.id]?.values?.[option.id]
      : undefined) ??
    group.values?.[option.id] ??
    option.default
  );
}
const canEdit = computed(() => !!profile.value && !model.value.disabled);
const markdownBase = computed(() => (props.agent ? ir.value.base : undefined));
const markdownStyle = computed({
  get: () =>
    markdownBase.value
      ? (profile.value?.byPreset?.[markdownBase.value.id]?.markdownStyle ?? {})
      : (profile.value?.markdownStyle ?? {}),
  set: (
    value: import("@/shared/rich-text/types").RichTextRendererStyleOptions
  ) => {
    const base = markdownBase.value;
    update((p) => {
      const owner = base ? ((p.byPreset ??= {})[base.id] ??= {}) : p;
      if (Object.keys(value).length) owner.markdownStyle = value;
      else delete owner.markdownStyle;
    });
  },
});
const css = computed({
  get: () =>
    tab.value === "common"
      ? (model.value.commonCss ?? "")
      : (profile.value?.css ?? ""),
  set: (text: string) => {
    if (builtin.value) return;
    if (tab.value === "common") commit({ ...model.value, commonCss: text });
    else update((p) => (p.css = text));
  },
});
async function addImage(wallpaper = false) {
  const key = selectedKey.value,
    editTarget = target.value;
  try {
    const file = await open({
      title: wallpaper ? "选择聊天壁纸" : "选择装饰图片",
      multiple: false,
      filters: [
        {
          name: "图片",
          extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif"],
        },
      ],
    });
    if (
      typeof file !== "string" ||
      key !== selectedKey.value ||
      editTarget !== target.value
    )
      return;
    const name = file.split(/[\\/]/).at(-1)!;
    const filename =
      crypto.randomUUID() + "." + name.split(".").at(-1)!.toLowerCase();
    await invoke("copy_file_to_app_data", {
      sourcePath: file,
      subdirectory: "chat-appearance",
      newFilename: filename,
    });
    if (key !== selectedKey.value || editTarget !== target.value) return;
    const source = `preset://local/${filename}`;
    if (wallpaper) setWallpaper(source);
    else adjust(key, { source });
  } catch (error) {
    errorHandler.error(
      error,
      wallpaper ? "导入聊天壁纸失败" : "导入装饰图片失败"
    );
  }
}
const activeIndex = computed(
  () =>
    profile.value?.layers.findIndex((l) => l.id === chosen.value?.layer.id) ??
    -1
);
const view = computed(() => ({
  activity: activity.value,
  interactions: previewInteractions.value,
  dark: dark.value,
  detached: variant.value === "detached",
  width: frameWidth.value,
  railCollapsed: rail.value === "icons",
}));
const selectedSlot = computed(
  () => chosen.value?.patch?.slot ?? chosen.value?.layer.slot
);
const isRail = computed(() => selectedSlot.value === "shell.rail.bottom");
const states = computed(() =>
  (Object.keys(conditions) as Condition[]).filter((state) =>
    isRail.value ? state !== "detached" : state !== "railCollapsed"
  )
);
watch(
  selectedSlot,
  (slot) => {
    if (variant.value && !states.value.includes(variant.value))
      variant.value = "";
    if (slot?.startsWith("nav.")) {
      if (compact.value) windowWidth.value = 900;
      showNav.value = true;
    }
    if (slot?.startsWith("pane.")) showPane.value = true;
    if (isRail.value) rail.value = "expanded";
  },
  { immediate: true }
);
watch(rail, (mode) => {
  if (mode !== "icons" && variant.value === "railCollapsed") variant.value = "";
});
</script>
<template>
  <section class="appearance-editor" :class="{ 'role-editor': !!agent }">
    <div class="profile-tools">
      <select
        aria-label="当前外观"
        class="profile-select"
        :value="model.activeId"
        @change="select(($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!agent" value="none">应用默认</option>
        <option v-for="p in available" :key="p.id" :value="p.id">
          {{ p.name }}
        </option>
      </select>
      <button
        type="button"
        :disabled="model.disabled"
        title="新建"
        @click="create()"
      >
        <Plus />新建
      </button>
      <button
        type="button"
        :disabled="!profile || model.disabled"
        title="复制为可编辑副本"
        @click="create(true)"
      >
        <Copy />复制
      </button>
      <button
        type="button"
        :disabled="!profile || builtin"
        title="删除当前外观"
        @click="removeProfile"
      >
        <Trash2 />
      </button>
      <span class="spacer" />
      <template v-if="!agent"
        ><button
          type="button"
          title="撤销"
          :disabled="!history.length"
          @click="undo()"
        >
          <Undo2 /></button
        ><button
          type="button"
          title="重做"
          :disabled="!future.length"
          @click="undo(true)"
        >
          <Redo2 /></button
      ></template>
      <el-switch
        v-else
        active-text="启用"
        :model-value="!model.disabled"
        @change="commit({ ...model, disabled: !$event })"
      />
    </div>
    <div v-if="model.disabled" class="hint">
      外观已停用。确认信任该来源后再启用，样式可能加载外部图片。
    </div>
    <div v-else class="profile-tools profile-settings">
      <template v-if="profile">
        <input
          v-if="!builtin"
          aria-label="外观名称"
          :value="profile.name"
          @change="
            update(
              (p) =>
                (p.name =
                  ($event.target as HTMLInputElement).value.trim() || p.name)
            )
          "
        />
        <span v-else class="hint">修改内置预设时自动创建副本</span>
        <template v-if="agent">
          <label
            >基础预设
            <select
              aria-label="基础预设"
              :value="profile.base ?? 'follow'"
              @change="
                update(
                  (p) => (p.base = ($event.target as HTMLSelectElement).value)
                )
              "
            >
              <option value="follow">
                跟随全局 ·
                {{
                  baseOptions.find((b) => b.id === library?.activeId)?.name ??
                  "应用默认"
                }}
              </option>
              <option value="none">独立外观</option>
              <option v-for="p in baseOptions" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
              <option
                v-if="
                  profile.base &&
                  !['none', 'follow'].includes(profile.base) &&
                  !ir.base
                "
                :value="profile.base"
              >
                原预设已移除，请重新指定
              </option>
            </select></label
          >
        </template>
        <label v-if="tab !== 'markdown'" class="shell-choice"
          >窗口外框
          <span
            v-if="ir.shell"
            class="shell-swatch"
            :class="`shell-${ir.shell}`"
            :style="{ colorScheme: dark ? 'dark' : 'light' }"
            aria-hidden="true"
          />
          <select
            aria-label="窗口外框"
            :value="profile.shell ?? (agent ? '' : 'desktop')"
            @change="changeShell"
          >
            <option v-if="agent" value="">跟随基础预设</option>
            <option value="desktop">桌面配色</option>
            <option
              v-for="(name, key) in shellPalettes"
              :key="key"
              :value="key"
            >
              {{ name }}
            </option>
          </select>
        </label>
      </template>
      <div v-if="tab !== 'markdown'" class="wallpaper-controls">
        <label v-if="libraryOptions.length"
          >素材来源
          <select v-model="selectedLibrary" aria-label="素材来源">
            <option value="">{{ agent ? "当前角色" : "公共图库" }}</option>
            <option
              v-for="owner in libraryOptions.filter(
                (o) => agent || o.id !== PUBLIC_LIBRARY
              )"
              :key="owner.id"
              :value="owner.id"
            >
              {{ owner.displayName || owner.name }} · {{ owner.shortId }}
            </option>
          </select>
        </label>
        <label
          >聊天壁纸
          <select
            aria-label="聊天壁纸"
            :value="wallpaperSource"
            @change="setWallpaper(($event.target as HTMLSelectElement).value)"
          >
            <option v-if="agent" value="">跟随基础预设</option>
            <option value="global">沿用全局壁纸</option>
            <option value="solid">纯色背景</option>
            <option value="snow">初雪 · 月下雪山</option>
            <option
              v-if="
                wallpaperSource &&
                customWallpaper &&
                !builtinByUrl.has(wallpaperSource) &&
                !wallpaperImages.some((i) => i.value === wallpaperSource)
              "
              :value="wallpaperSource"
            >
              图片已移除，请重新选择
            </option>
            <optgroup v-if="wallpaperImages.length" label="我的图片">
              <option
                v-for="item in wallpaperImages"
                :key="item.value"
                :value="item.value"
              >
                {{ item.label }}
              </option>
            </optgroup>
            <optgroup
              v-for="group in BUILTIN_WALLPAPER_GROUPS"
              :key="group.id"
              :label="'内置壁纸 · ' + group.name"
            >
              <option
                v-for="item in group.items"
                :key="item.id"
                :value="item.url"
              >
                {{ item.name }}
              </option>
            </optgroup>
          </select>
        </label>
        <button type="button" @click="agent ? emit('assets') : addImage(true)">
          <Plus />{{ agent ? "角色素材" : "本地图片" }}
        </button>
        <label v-if="customWallpaper && wallpaperSource"
          >壁纸不透明度
          <input
            type="range"
            min="0"
            max="100"
            :value="ir.wallpaper.opacity ?? 80"
            @input="
              setWallpaperOpacity(
                Number(($event.target as HTMLInputElement).value)
              )
            "
          />
          <output>{{ ir.wallpaper.opacity ?? 80 }}%</output>
        </label>
      </div>
    </div>
    <div
      v-if="!model.disabled"
      class="studio"
      :class="{ typesetting: tab === 'markdown' }"
    >
      <div v-if="tab !== 'markdown'" class="canvas-column">
        <div class="canvas-controls">
          <select v-model="activity" aria-label="预览状态">
            <option v-for="(label, key) in activities" :key="key" :value="key">
              {{ label }}
            </option>
          </select>
          <el-popover trigger="click" placement="bottom-start" :width="180">
            <template #reference>
              <button
                type="button"
                :class="{ active: previewInteractions.length }"
              >
                交互状态<span v-if="previewInteractions.length">{{
                  previewInteractions.length
                }}</span>
              </button>
            </template>
            <el-checkbox-group
              v-model="previewInteractions"
              class="preview-interactions"
              aria-label="预览交互状态"
            >
              <el-checkbox
                v-for="(label, key) in interactions"
                :key="key"
                :value="key"
              >
                {{ label }}
              </el-checkbox>
            </el-checkbox-group>
          </el-popover>
          <select v-model="windowWidth" aria-label="预览窗口宽度">
            <option v-for="w in [600, 900, 1280, 1600]" :key="w" :value="w">
              {{ w }} px
            </option>
          </select>
          <select v-model="rail" aria-label="预览模块栏">
            <option value="expanded">展开栏</option>
            <option value="icons">图标栏</option>
            <option value="hidden">无常驻栏</option>
          </select>
          <span class="spacer" />
          <button
            type="button"
            :title="
              compact ? '选择 900 px 或更宽的窗口预览会话栏' : '预览会话栏'
            "
            :disabled="compact"
            :aria-pressed="showNav && !compact"
            :class="{ active: showNav && !compact }"
            @click="showNav = !showNav"
          >
            <PanelLeft />
          </button>
          <button
            type="button"
            title="预览功能区"
            :aria-pressed="showPane"
            :class="{ active: showPane }"
            @click="showPane = !showPane"
          >
            <PanelRight />
          </button>
          <button
            type="button"
            :title="dark ? '预览浅色' : '预览深色'"
            @click="dark = !dark"
          >
            <Sun v-if="dark" /><Moon v-else />
          </button>
        </div>
        <AppearancePreview
          :ir="ir"
          :agent="agent"
          :selected="selectedKey"
          :rail="rail"
          :nav="showNav && !compact"
          :pane="showPane"
          @toggle-rail="rail = rail === 'icons' ? 'expanded' : 'icons'"
          @close-pane="showPane = false"
          @measure="frameWidth = $event"
          :target="target"
          :variant="variant"
          :dark="dark"
          :activity="activity"
          :interactions="previewInteractions"
          :window-width="windowWidth"
          :detached="variant === 'detached'"
          @pick="pick"
          @adjust="adjust"
        />
        <div v-if="isRail && !ir.allowShell" class="hint">
          在聊天外观中开启「允许聊天外观延伸到标题栏和模块导航」后显示挂件。
        </div>
        <div v-else-if="isRail && rail === 'hidden'" class="hint">
          选择展开栏或图标栏预览挂件。
        </div>
        <div v-else-if="isRail && rail === 'icons' && !variant" class="hint">
          正在编辑基础构图。要单独调整图标栏，请选择「模块栏折叠」。
        </div>
        <div v-else class="hint">拖动选中图层调整位置，滚轮缩放。</div>
        <div class="options" v-for="(group, index) in groups" :key="index">
          <b>{{ group.name }}</b>
          <label
            v-for="o in group.options"
            :key="o.id"
            v-show="!o.wallpaper || o.wallpaper === ir.wallpaper.source"
            >{{ o.label }}
            <template v-if="o.type === 'range'"
              ><input
                type="range"
                :min="o.min"
                :max="o.max"
                :step="o.step ?? 1"
                :value="optionValue(group, o)"
                @input="
                  setOption(
                    group,
                    o,
                    Number(($event.target as HTMLInputElement).value)
                  )
                "
              /><span>{{ optionValue(group, o) }}{{ o.unit }}</span></template
            >
            <input
              v-else-if="o.type === 'toggle'"
              type="checkbox"
              :checked="!!optionValue(group, o)"
              @change="
                setOption(group, o, ($event.target as HTMLInputElement).checked)
              "
            />
            <input
              v-else-if="o.type === 'color'"
              type="color"
              :value="optionValue(group, o)"
              @input="
                setOption(group, o, ($event.target as HTMLInputElement).value)
              "
            />
            <select
              v-else
              :value="optionValue(group, o)"
              @change="
                setOption(group, o, ($event.target as HTMLSelectElement).value)
              "
            >
              <option v-for="c in o.choices" :key="c">{{ c }}</option>
            </select>
            <button
              type="button"
              title="恢复默认"
              @click.prevent="setOption(group, o)"
            >
              <RotateCcw />
            </button>
          </label>
        </div>
      </div>
      <div class="tools-column">
        <div class="editor-tabs">
          <button
            type="button"
            :class="{ active: tab === 'layers' }"
            @click="tab = 'layers'"
          >
            图层</button
          ><button
            type="button"
            :class="{ active: tab === 'avatars' }"
            :disabled="!profile"
            @click="
              tab = 'avatars';
              previewAvatar(avatarState);
            "
          >
            头像</button
          ><button
            type="button"
            :class="{ active: tab === 'markdown' }"
            @click="tab = 'markdown'"
          >
            正文排版</button
          ><button
            type="button"
            :class="{ active: tab === 'css' }"
            :disabled="!profile"
            @click="tab = 'css'"
          >
            {{ agent ? "方案 CSS" : "预设 CSS" }}</button
          ><button
            v-if="agent"
            type="button"
            :class="{ active: tab === 'common' }"
            @click="tab = 'common'"
          >
            通用 CSS
          </button>
        </div>
        <template v-if="tab === 'layers'">
          <div class="add-line">
            <select v-model="addSlot" aria-label="添加到">
              <option v-for="(name, key) in slots" :key="key" :value="key">
                {{ name }}
              </option></select
            ><button type="button" :disabled="model.disabled" @click="addLayer">
              <Plus />添加图层
            </button>
          </div>
          <div class="layer-list">
            <div v-if="!layers.length" class="hint">
              选择位置添加图片，或切换到带图层的预设。
            </div>
            <div
              v-for="item in layers"
              :key="item.key"
              class="layer-item"
              :class="{ active: selectedKey === item.key }"
            >
              <button class="layer-pick" type="button" @click="pick(item.key)">
                <span>{{ item.layer.name }}</span
                ><small
                  >{{ agent && item.inherited ? "继承 · " : ""
                  }}{{ slots[item.patch?.slot ?? item.layer.slot] }}</small
                >
              </button>
              <button
                type="button"
                title="切换图层可见性"
                @click="
                  changeLayer(
                    item,
                    (p) =>
                      (p.visible = !(
                        item.patch?.visible ??
                        item.layer.visible ??
                        true
                      ))
                  )
                "
              >
                <Eye
                  v-if="item.patch?.visible ?? item.layer.visible ?? true"
                /><EyeOff v-else />
              </button>
            </div>
          </div>
          <template v-if="chosen && canEdit">
            <div class="edit-target">
              <select
                aria-label="编辑状态"
                :value="variant"
                @change="
                  changeVariant(
                    ($event.target as HTMLSelectElement).value as Condition
                  )
                "
              >
                <option value="">基础构图</option>
                <option v-for="state of states" :key="state" :value="state">
                  {{ conditions[state]
                  }}{{
                    chosen.layer.variants?.[state] ||
                    chosen.patch?.variants?.[state]
                      ? " · 已调整"
                      : ""
                  }}
                </option>
              </select>
              <span class="spacer" />
              <template v-if="!selectedOverride">
                <button
                  type="button"
                  title="向上移"
                  :disabled="activeIndex >= (profile?.layers.length ?? 0) - 1"
                  @click="reorder(1)"
                >
                  <ArrowUp /></button
                ><button
                  type="button"
                  title="向下移"
                  :disabled="activeIndex <= 0"
                  @click="reorder(-1)"
                >
                  <ArrowDown /></button
                ><button type="button" title="移除图层" @click="reorder(0)">
                  <Trash2 />
                </button>
              </template>
            </div>
            <LayerInspector
              :key="selectedKey + target"
              :item="chosen"
              :variant="variant"
              :inherited="!!selectedOverride"
              :view="view"
              :images="sourceOptions"
              @patch="adjust(selectedKey, $event)"
              @reset="clearPatch"
              @rename="
                (name) =>
                  changeLayer(chosen!, (l) => ((l as Layer).name = name))
              "
              @assets="agent ? emit('assets') : addImage()"
            />
          </template>
        </template>
        <div v-else-if="tab === 'avatars'" class="avatar-settings">
          <label
            >切换条件
            <select
              :value="avatarState"
              @change="
                previewAvatar(
                  ($event.target as HTMLSelectElement).value as
                    Activity | Interaction
                )
              "
            >
              <option
                v-for="(label, key) in avatarStates"
                :key="key"
                :value="key"
              >
                {{ label }}
              </option>
            </select>
          </label>
          <label v-for="target in ['topbar', 'message'] as const" :key="target">
            {{ target === "topbar" ? "顶栏头像" : "生成中的头像" }}
            <select
              :value="profile?.avatars?.[target]?.[avatarState] ?? ''"
              @change="changeAvatar(target, $event)"
            >
              <option value="">沿用原头像或预设</option>
              <option
                v-for="item in sourceOptions"
                :key="item.value"
                :value="item.value"
              >
                {{ item.label }}
              </option>
            </select>
          </label>
          <span class="hint">回复结束后，消息恢复发送时的头像。</span>
        </div>
        <template v-else-if="tab !== 'markdown'">
          <div v-if="builtin" class="hint">
            点击「复制」后编辑这套预设的 CSS。
          </div>
          <div v-else class="hint">
            {{
              tab === "common"
                ? "应用于这个角色的所有方案。"
                : "仅在当前外观生效。"
            }}
          </div>
          <div class="code">
            <RichCodeEditor
              :key="tab + model.activeId"
              v-model="css"
              :read-only="builtin"
              language="css"
              editor-type="codemirror"
            />
          </div>
          <code v-if="chosen && !isRail"
            >[data-layer="{{ chosen.layer.id }}"]</code
          >
          <code v-if="chosen?.layer.source"
            >url("{{ chosen.layer.source }}")</code
          >
        </template>
      </div>
      <MarkdownStyleEditor
        v-if="tab === 'markdown'"
        v-model="markdownStyle"
        scope="theme"
        :ir="ir"
        :agent="agent"
        :base-style="markdownBase?.markdownStyle"
        :caption="
          markdownBase
            ? '角色覆盖 · ' + markdownBase.name
            : (profile?.name ?? '自定义预设')
        "
        follow-page-scroll
        @css="tab = 'css'"
      />
    </div>
  </section>
</template>
<style scoped>
.role-editor {
  --preview-height: clamp(260px, 36vh, 490px);
}
.appearance-editor {
  container: studio / inline-size;
  color: var(--text-color);
  font-size: 13px;
  min-width: 0;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(:is(button, input, select)) {
  font: inherit;
  color: inherit;
  box-sizing: border-box;
  min-width: 0;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(
    :is(select, input:not([type="range"], [type="checkbox"], [type="color"]))
  ) {
  height: 31px;
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding-inline: 7px;
  max-width: 100%;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options) :deep(option) {
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(button:not(.el-switch__core)) {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  padding: 5px 7px;
  background: transparent;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(button:disabled) {
  opacity: 0.42;
  cursor: default;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(button:hover:not(:disabled)),
.layer-item:hover {
  background: var(--hover-bg);
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(button.active),
.layer-item.active,
.add-line button {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  color: var(--primary-color);
}
:is(.profile-tools, .tools-column, .canvas-controls, .options)
  :deep(button svg) {
  width: 16px;
  height: 16px;
}
:is(.profile-tools, .tools-column, .canvas-controls, .options) :deep(input) {
  accent-color: var(--primary-color);
}
.profile-tools,
.canvas-controls,
.editor-tabs,
.add-line,
.edit-target {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: 34px;
  flex-wrap: wrap;
}
.avatar-settings,
.avatar-settings label {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.avatar-settings {
  gap: 16px;
  align-content: start;
}
.avatar-settings select {
  width: 100%;
  min-width: 0;
}
.preview-interactions {
  display: grid;
}
.profile-tools {
  margin-bottom: 8px;
}
.profile-settings {
  column-gap: 16px;
}
.wallpaper-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.wallpaper-controls label {
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
}
.wallpaper-controls input[type="range"] {
  width: 152px;
}
.wallpaper-controls select {
  width: 188px;
}
.wallpaper-controls output {
  min-width: 4ch;
  font-variant-numeric: tabular-nums;
}
.shell-choice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.shell-swatch {
  width: 26px;
  height: 16px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: linear-gradient(
    110deg,
    var(--shell-base) 52%,
    var(--shell-edge) 53% 78%,
    var(--primary-color) 79%
  );
}
.profile-select,
.add-line select {
  flex: 1;
  max-width: 300px;
}
.spacer {
  flex: 1;
}
.studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, 38%);
  gap: 20px;
  align-items: start;
}
.studio.typesetting {
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
.typesetting .tools-column {
  border: 0;
  padding: 0;
}
.canvas-column,
.tools-column,
.options {
  display: grid;
  min-width: 0;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
.canvas-column {
  position: sticky;
  top: 54px;
}
.tools-column {
  border-left: 1px solid var(--border-color);
  padding-left: 16px;
}
.editor-tabs {
  border-bottom: 1px solid var(--border-color);
  padding-bottom: 5px;
}
.layer-list {
  overflow: auto;
  max-height: 154px;
  border: 1px solid var(--border-color);
  padding: 4px;
  border-radius: 8px;
}
.layer-item {
  display: flex;
  align-items: center;
  border-radius: 6px;
  gap: 4px;
}
.appearance-editor .layer-item .layer-pick {
  flex: 1;
  justify-content: space-between;
  overflow: hidden;
}
.layer-pick span,
.layer-pick small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.layer-pick small {
  color: var(--text-color-light);
}
.hint {
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.6;
}
.options {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 256px), 1fr));
}
.options b {
  grid-column: 1 / -1;
}
.options label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.options input[type="range"] {
  flex: 1;
  width: 0;
}
.options span {
  min-width: 49px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.code {
  height: clamp(340px, 52vh, 630px);
  min-width: 0;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--border-color);
}
code {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--text-color-light);
  user-select: text;
}
@container studio (max-width:680px) {
  .studio {
    grid-template-columns: minmax(0, 1fr);
  }
  .canvas-column {
    position: static;
  }
  .tools-column {
    border-left: 0;
    padding-left: 0;
  }
}
</style>
