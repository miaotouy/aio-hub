<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div class="editor-row attachments-row">
    <span class="field-label">附件</span>
    <div class="attachments-area">
      <div v-if="attachments.length" class="attachment-list">
        <div
          v-for="(item, index) in attachments"
          :key="item.key"
          class="attachment-item"
          :class="{ 'has-thumbnail': item.type === 'image' && item.url }"
        >
          <button
            v-if="item.type === 'image' && item.url"
            type="button"
            class="attachment-thumbnail"
            :title="'预览 ' + item.name"
            @click="handlePreviewImage(item.key)"
          >
            <img
              :src="item.url"
              :alt="item.name"
              class="thumbnail-img"
              loading="lazy"
            />
            <span class="thumbnail-overlay"><Eye :size="14" /></span>
          </button>
          <FileIcon
            v-else
            :file-name="item.filename"
            :file-type="item.type"
            :size="16"
          />
          <span class="attachment-name" :title="item.filename">{{
            item.name
          }}</span>
          <span class="attachment-owner">
            {{ item.ownerLabel }}
          </span>
          <span v-if="!item.resolved" class="attachment-missing"
            >素材缺失或无法读取</span
          >
          <el-button
            v-if="item.type === 'video' && item.url"
            link
            size="small"
            type="primary"
            aria-label="预览视频"
            @click="handlePreviewVideo(item)"
          >
            <el-icon><Play :size="14" /></el-icon>
          </el-button>
          <el-button
            v-if="item.type === 'audio' && item.url"
            link
            size="small"
            type="primary"
            :aria-label="playingAudioId === item.key ? '停止播放' : '试听'"
            @click="handlePreviewAudio(item)"
          >
            <el-icon>
              <Square v-if="playingAudioId === item.key" :size="14" />
              <Play v-else :size="14" />
            </el-icon>
          </el-button>
          <el-button
            link
            size="small"
            type="primary"
            @click="beginReplacement(index)"
          >
            重选
          </el-button>
          <el-button
            link
            size="small"
            type="danger"
            :aria-label="'移除 ' + item.name"
            @click="removeAttachment(index)"
          >
            <el-icon><Close /></el-icon>
          </el-button>
        </div>
      </div>
      <el-popover
        v-model:visible="assetSelectorVisible"
        placement="bottom-start"
        :width="380"
        trigger="click"
        @hide="replacementIndex = undefined"
      >
        <template #reference>
          <el-button size="small" plain @click="replacementIndex = undefined">
            <el-icon style="margin-right: 4px"
              ><Paperclip :size="14"
            /></el-icon>
            从角色素材库选择
          </el-button>
        </template>
        <div class="asset-selector-popover">
          <span v-if="replacementIndex !== undefined" class="replacement-title">
            重选 {{ attachments[replacementIndex]?.name }}
          </span>
          <el-radio-group
            v-if="viewer"
            v-model="mode"
            size="small"
            aria-label="附件引用方式"
          >
            <el-radio-button value="fixed">固定素材</el-radio-button>
            <el-radio-button value="relative">跟随当前角色</el-radio-button>
          </el-radio-group>
          <el-input
            v-model="assetSearchQuery"
            placeholder="搜索角色、短 ID、分组或素材"
            size="small"
            clearable
            aria-label="搜索素材"
          />
          <div class="asset-selector-list">
            <section v-for="section in sections" :key="section.key">
              <div class="asset-section-label">{{ section.label }}</div>
              <button
                v-for="{ asset, key, reference } in section.choices"
                :key="key"
                type="button"
                class="asset-selector-item"
                :class="{ 'is-selected': reference && isSelected(reference) }"
                :aria-pressed="
                  replacementIndex === undefined && reference
                    ? isSelected(reference)
                    : undefined
                "
                :disabled="
                  !reference ||
                  (replacementIndex !== undefined &&
                    isSelected(reference, replacementIndex))
                "
                :title="reference ? undefined : unavailableReason"
                @click="reference && chooseAttachment(reference)"
              >
                <FileIcon
                  :file-name="asset.filename"
                  :file-type="mapAgentAssetFileType(asset.type)"
                  :size="20"
                />
                <span class="asset-info">
                  <span class="asset-handle">{{ asset.id }}</span>
                  <span class="asset-filename">{{ asset.filename }}</span>
                </span>
                <el-icon
                  v-if="reference && isSelected(reference)"
                  class="asset-check"
                  ><Check
                /></el-icon>
              </button>
            </section>
            <div v-if="!sections.length" class="asset-empty">无匹配素材</div>
          </div>
        </div>
      </el-popover>
    </div>
  </div>
  <VideoViewer
    v-model:visible="videoPreviewVisible"
    :src="videoPreviewSrc"
    :title="videoPreviewTitle"
  />
</template>

<script setup lang="ts">
import { resolveMediaSource, type MediaSourceLease } from "@/utils/mediaSource";
import {
  ref,
  computed,
  inject,
  watch,
  onBeforeUnmount,
  type ShallowRef,
} from "vue";
import type { PresetAttachmentRef } from "@/shared/chat/types/message";
import type { AgentAsset, ChatAgent } from "@/shared/agents/types";
import type { AssetType } from "@/types/asset-management";
import { effectiveAssetGroup } from "@/shared/agents/asset-refs";
import { useAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { Close, Check } from "@element-plus/icons-vue";
import { Eye, Play, Square, Paperclip } from "lucide-vue-next";
import FileIcon from "@/components/common/FileIcon.vue";
import VideoViewer from "@/components/common/VideoViewer.vue";
import { buildAgentAssetUrlSync } from "../../utils/agentAssetUtils";
import { useImageViewer } from "@/composables/useImageViewer";
import type { AgentAssetDraft } from "../../services/agentAssetDraft";
import {
  fixedPresetAsset,
  listPresetAssets,
  presetAssetGroupLabel,
  presetAssetOwnerLabel,
  resolveEditorPresetAsset,
  type PresetAssetChoice,
} from "./presetAttachmentAssets";

const props = withDefaults(
  defineProps<{
    modelValue?: PresetAttachmentRef[];
    availableAssets: AgentAsset[];
    agentId?: string;
    agentName?: string;
    assetGroups?: ChatAgent["assetGroups"];
  }>(),
  {
    modelValue: () => [],
  }
);
const emit = defineEmits<{
  (e: "update:modelValue", value: PresetAttachmentRef[]): void;
}>();

const { viewer, libraries } = useAgentAssetContext();
const imageViewer = useImageViewer();
const assetDraft = inject<ShallowRef<AgentAssetDraft | undefined> | null>(
  "agent-asset-draft",
  null
);
const fallback = computed(() => ({
  id: props.agentId,
  name: props.agentName,
  assets: props.availableAssets,
  assetGroups: props.assetGroups,
}));

const assetSelectorVisible = ref(false);
const assetSearchQuery = ref("");
const mode = ref<"fixed" | "relative">("fixed");
const replacementIndex = ref<number>();

function mapAgentAssetFileType(type?: AgentAsset["type"]): AssetType {
  return type === "image" || type === "audio" || type === "video"
    ? type
    : "document";
}

function resolveReference(reference: PresetAttachmentRef) {
  return resolveEditorPresetAsset(
    reference,
    viewer.value,
    libraries.value,
    fallback.value
  );
}

function choiceReference(
  choice: PresetAssetChoice
): PresetAttachmentRef | undefined {
  if (viewer.value && mode.value === "fixed") return fixedPresetAsset(choice);
  const reference = { assetId: choice.asset.id };
  if (resolveReference(reference)?.asset === choice.asset) return reference;
}

const unavailableReason = computed(() =>
  viewer.value && mode.value === "fixed"
    ? "素材暂未取得条目身份"
    : "同名素材，请使用固定素材"
);
const sections = computed(() => {
  const query = assetSearchQuery.value.trim().toLowerCase();
  const groups = new Map<
    string,
    {
      key: string;
      label: string;
      choices: {
        asset: AgentAsset;
        key: string;
        reference?: PresetAttachmentRef;
      }[];
    }
  >();
  for (const choice of listPresetAssets(
    viewer.value,
    libraries.value,
    fallback.value
  )) {
    const { owner, asset } = choice;
    if (
      mode.value === "relative" &&
      viewer.value &&
      owner.id !== viewer.value.id
    )
      continue;
    const label = [
      presetAssetOwnerLabel(owner),
      presetAssetGroupLabel(choice),
    ].join(" / ");
    if (
      query &&
      ![
        label,
        owner.name,
        asset.group,
        asset.id,
        asset.filename,
        asset.description,
      ].some((part) => part?.toLowerCase().includes(query))
    )
      continue;
    const key = JSON.stringify([owner.id, effectiveAssetGroup(asset, owner)]);
    let section = groups.get(key);
    if (!section) {
      section = { key, label, choices: [] };
      groups.set(key, section);
    }
    section.choices.push({
      asset,
      key: asset.entryId ?? JSON.stringify([asset.id, asset.path]),
      reference: choiceReference(choice),
    });
  }
  return [...groups.values()];
});

function referenceKey(reference: PresetAttachmentRef) {
  return reference.binding
    ? JSON.stringify([reference.binding.agentId, reference.binding.entryId])
    : JSON.stringify([reference.assetId]);
}

function isSelected(reference: PresetAttachmentRef, except?: number) {
  const key = referenceKey(reference);
  return props.modelValue.some(
    (item, index) => index !== except && referenceKey(item) === key
  );
}

function chooseAttachment(reference: PresetAttachmentRef) {
  const next = [...props.modelValue];
  const index = replacementIndex.value;
  if (index !== undefined) {
    const previous = next[index];
    if (!previous || isSelected(reference, index)) return;
    next[index] = { ...reference, description: previous.description };
    assetSelectorVisible.value = false;
    replacementIndex.value = undefined;
  } else {
    const key = referenceKey(reference);
    const existing = next.findIndex((item) => referenceKey(item) === key);
    if (existing < 0) next.push(reference);
    else next.splice(existing, 1);
  }
  emit("update:modelValue", next);
}

function beginReplacement(index: number) {
  const item = props.modelValue[index];
  if (!item) return;
  replacementIndex.value = index;
  mode.value = item.binding || !resolveReference(item) ? "fixed" : "relative";
  assetSearchQuery.value = "";
  assetSelectorVisible.value = true;
}

function removeAttachment(index: number) {
  const next = [...props.modelValue];
  next.splice(index, 1);
  resetSearch();
  emit("update:modelValue", next);
}

function resetSearch() {
  assetSelectorVisible.value = false;
  replacementIndex.value = undefined;
  assetSearchQuery.value = "";
  mode.value = "fixed";
}

function assetUrl(resolved?: PresetAssetChoice) {
  if (!resolved) return "";
  const { asset, owner } = resolved;
  if (owner.id === (viewer.value?.id ?? props.agentId)) {
    const staged = assetDraft?.value?.preview(asset.path);
    if (staged) return staged;
  }
  return (owner.id && buildAgentAssetUrlSync(asset, { id: owner.id })) || "";
}

const attachments = computed(() =>
  props.modelValue.map((reference, index) => {
    const resolved = resolveReference(reference);
    const asset = resolved?.asset;
    return {
      key: JSON.stringify([referenceKey(reference), index]),
      resolved,
      type: mapAgentAssetFileType(asset?.type),
      url: assetUrl(resolved),
      name: asset?.description || asset?.id || reference.assetId,
      filename: asset?.filename ?? reference.assetId,
      ownerLabel: reference.binding
        ? "固定 · " +
          presetAssetOwnerLabel(
            resolved?.owner ?? {
              name: reference.binding.name ?? "来源角色",
              shortId: reference.binding.shortId,
            }
          )
        : "跟随当前角色",
    };
  })
);

type Attachment = (typeof attachments.value)[number];

function handlePreviewImage(key: string) {
  const images = attachments.value.filter(
    ({ type, url }) => type === "image" && url
  );
  const index = images.findIndex((item) => item.key === key);
  if (index >= 0)
    imageViewer.show(
      images.map(({ url }) => url),
      index
    );
}

const videoPreviewVisible = ref(false);
const videoPreviewSrc = ref("");
const videoPreviewTitle = ref("");

function handlePreviewVideo(item: Attachment) {
  videoPreviewSrc.value = item.url;
  videoPreviewTitle.value = item.name;
  videoPreviewVisible.value = true;
}

const playingAudioId = ref<string | null>(null);
let playingAudioUrl = "";
let currentAudioEl: HTMLAudioElement | null = null;
let currentAudioLease: MediaSourceLease | undefined;
let audioRequest = 0;

async function handlePreviewAudio(item: Attachment) {
  if (playingAudioId.value === item.key) {
    stopAudio();
    return;
  }
  stopAudio();
  if (!item.url) return;
  const request = audioRequest;
  playingAudioId.value = item.key;
  playingAudioUrl = item.url;
  try {
    const lease = await resolveMediaSource(item.url);
    if (request !== audioRequest) {
      await lease.release();
      return;
    }
    currentAudioLease = lease;
    currentAudioEl = new Audio(lease.url);
    currentAudioEl.volume = 0.5;
    currentAudioEl.addEventListener("ended", stopAudio);
    currentAudioEl.addEventListener("error", stopAudio);
    await currentAudioEl.play();
  } catch {
    if (request === audioRequest) stopAudio();
  }
}

function stopAudio() {
  audioRequest++;
  void currentAudioLease?.release();
  currentAudioLease = undefined;
  if (currentAudioEl) {
    currentAudioEl.pause();
    currentAudioEl.removeEventListener("ended", stopAudio);
    currentAudioEl.removeEventListener("error", stopAudio);
    currentAudioEl.removeAttribute("src");
    currentAudioEl.load();
    currentAudioEl = null;
  }
  playingAudioId.value = null;
  playingAudioUrl = "";
}

watch(attachments, (items) => {
  if (
    playingAudioId.value &&
    !items.some(
      ({ key, url }) => key === playingAudioId.value && url === playingAudioUrl
    )
  )
    stopAudio();
  if (
    videoPreviewVisible.value &&
    !items.some(({ url }) => url === videoPreviewSrc.value)
  )
    videoPreviewVisible.value = false;
});
onBeforeUnmount(stopAudio);
defineExpose({ resetSearch });
</script>
<style scoped>
/* 附件区域 */
.editor-row {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.field-label {
  width: 60px;
  font-weight: 500;
  color: var(--el-text-color-regular);
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.attachments-row {
  align-items: flex-start;
}

.attachments-area {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.attachment-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.attachment-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  max-width: 100%;
  gap: 4px;
  padding: 4px 8px;
  background: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  font-size: 13px;
}

.attachment-item.has-thumbnail {
  padding: 3px 8px 3px 3px;
}

/* 缩略图预览 */
.attachment-thumbnail {
  position: relative;
  padding: 0;
  border: 0;
  width: 32px;
  height: 32px;
  border-radius: 3px;
  overflow: hidden;
  cursor: pointer;
  flex-shrink: 0;
  background: var(--el-fill-color-lighter);
}

.attachment-thumbnail .thumbnail-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: filter 0.15s;
}

.attachment-thumbnail .thumbnail-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.4);
  color: white;
  opacity: 0;
  transition: opacity 0.15s;
}

.attachment-thumbnail:hover .thumbnail-img {
  filter: brightness(0.7);
}

.attachment-thumbnail:hover .thumbnail-overlay {
  opacity: 1;
}

.attachment-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--el-text-color-primary);
  font-weight: 500;
}

.attachment-owner {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.attachment-missing {
  font-size: 12px;
  color: var(--el-color-warning);
}

/* 资产选择器弹出层 */
.asset-selector-popover {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.replacement-title,
.asset-section-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.asset-section-label {
  padding: 4px 8px;
}

.asset-selector-list {
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.asset-selector-item {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 8px;
  padding: 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s;
}

.asset-selector-item:disabled {
  cursor: default;
  opacity: 0.55;
}

.asset-selector-item:hover:not(:disabled) {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 10%,
    transparent
  );
}

.asset-selector-item.is-selected {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.1)
  );
}

.asset-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.asset-handle {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.asset-filename {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-check {
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.asset-empty {
  padding: 16px;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>
