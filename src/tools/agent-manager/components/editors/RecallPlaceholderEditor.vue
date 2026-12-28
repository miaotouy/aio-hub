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
  <div class="kb-placeholder-editor">
    <el-form
      :model="form"
      label-width="100px"
      label-position="left"
      size="default"
    >
      <!-- 思绪集选择 -->
      <el-form-item label="思绪集">
        <el-select
          v-model="collection"
          placeholder="选择思绪集 (可选)"
          clearable
          filterable
          class="full-width"
        >
          <el-option label="所有已启用思绪集" value="" />
          <el-option
            v-for="base in recallStore.bases"
            :key="base.id"
            :label="base.name"
            :value="base.id"
          />
        </el-select>
        <div class="item-tip">留空则检索所有已启用的思绪集</div>
      </el-form-item>

      <!-- 召回上限 (非 static 模式显示) -->
      <el-form-item v-if="form.when !== 'static'" label="召回上限">
        <el-input-number
          v-model="form.limit"
          :min="1"
          :max="RECALL_PLACEHOLDER_MAX_LIMIT"
          :precision="0"
          placeholder="默认"
          controls-position="right"
        />
        <span class="unit">条</span>
      </el-form-item>

      <!-- 最低分数阈值 (非 static 模式显示) -->
      <el-form-item v-if="form.when !== 'static'" label="最低分数阈值">
        <div class="slider-container">
          <el-slider
            v-model="form.minScore"
            :min="0"
            :max="1"
            :step="0.05"
            :format-tooltip="(v: number) => v.toFixed(2)"
          />
          <span class="slider-value">{{ form.minScore?.toFixed(2) }}</span>
        </div>
        <div class="item-tip">仅返回相关度高于此分数的条目</div>
      </el-form-item>

      <!-- 激活模式 -->
      <el-form-item label="激活模式">
        <el-select
          v-model="form.when"
          aria-label="激活模式"
          class="full-width"
          @change="resetModeParams"
        >
          <el-option label="总是检索 (always)" value="always" />
          <el-option label="标签门控 (gate)" value="gate" />
          <el-option label="轮次常驻 (turn)" value="turn" />
          <el-option label="静态注入 (static)" value="static" />
        </el-select>
      </el-form-item>

      <!-- 模式参数: gate -->
      <el-form-item v-if="form.when === 'gate'" label="标签过滤">
        <el-select
          v-model="form.gateTags"
          multiple
          filterable
          allow-create
          default-first-option
          placeholder="输入标签并回车"
          class="full-width"
        >
          <el-option
            v-for="tag in allTags"
            :key="tag"
            :label="tag"
            :value="tag"
          />
        </el-select>
        <div class="item-tip">仅当用户消息包含这些标签时才触发检索</div>
      </el-form-item>

      <!-- 模式参数: turn -->
      <el-form-item v-if="form.when === 'turn'" label="轮次间隔">
        <el-input-number
          v-model="turnInterval"
          :min="1"
          :max="1000"
          :precision="0"
          controls-position="right"
        />
        <span class="unit">轮</span>
        <div class="item-tip">每隔多少轮对话触发一次检索</div>
      </el-form-item>

      <!-- 模式参数: static -->
      <template v-if="form.when === 'static'">
        <el-form-item label="注入范围">
          <el-radio-group v-model="staticType">
            <el-radio value="all">全部启用条目</el-radio>
            <el-radio value="select">指定条目</el-radio>
          </el-radio-group>
          <div class="item-tip">
            {{
              staticType === "all"
                ? "完整加载所选思绪集的全部启用条目，内容会占用对话上下文"
                : "从思绪集中选择要注入的条目"
            }}
          </div>
        </el-form-item>

        <!-- 条目选择器 (select 模式) -->
        <el-form-item v-if="staticType === 'select'" label="选择条目">
          <!-- 知识库选择 (用于加载条目列表) -->
          <el-select
            v-model="collection"
            placeholder="先选择一个思绪集"
            filterable
            class="full-width"
          >
            <el-option
              v-for="base in recallStore.bases"
              :key="base.id"
              :label="`${base.name} (${base.entryCount} 条)`"
              :value="base.id"
            />
          </el-select>

          <!-- 条目多选列表 -->
          <el-select
            v-if="staticRecallEntries.length > 0 || selectedEntryIds.length > 0"
            v-model="selectedEntryIds"
            multiple
            filterable
            placeholder="搜索并选择条目"
            class="full-width entry-select"
            :filter-method="filterEntries"
          >
            <el-option
              v-for="entry in filteredEntries"
              :key="entry.id"
              :label="entry.key"
              :value="entry.id"
            >
              <div class="entry-option">
                <span class="entry-key">{{ entry.key }}</span>
                <span v-if="entry.summary" class="entry-summary">{{
                  entry.summary
                }}</span>
              </div>
            </el-option>
          </el-select>

          <div v-if="collection && loadingEntries" class="item-tip">
            加载条目中...
          </div>
          <div
            v-if="
              collection && !loadingEntries && staticRecallEntries.length === 0
            "
            class="item-tip"
          >
            该思绪集暂无启用条目
          </div>

          <!-- 高级: 手动输入 ID -->
          <el-collapse class="manual-collapse">
            <el-collapse-item title="手动输入 ID（高级）">
              <el-input
                v-model="manualIds"
                type="textarea"
                :rows="2"
                placeholder="输入条目 ID，多个 ID 用逗号或换行分隔"
              />
            </el-collapse-item>
          </el-collapse>
        </el-form-item>
      </template>

      <!-- 预览 -->
      <div class="preview-section">
        <div class="preview-label">预览语法：</div>
        <span v-if="missingParameter" role="status">{{
          missingParameter
        }}</span>
        <code v-else class="preview-code">{{ generatedPlaceholder }}</code>
      </div>

      <!-- 操作 -->
      <div class="actions">
        <el-button @click="$emit('cancel')">取消</el-button>
        <el-button
          type="primary"
          :disabled="!!missingParameter"
          @click="handleInsert"
        >
          {{ isEdit ? "确认修改" : "插入占位符" }}
        </el-button>
      </div>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from "vue";
import { useRecallCollectionStore } from "@/tools/recall/stores/recallCollectionStore";
import { loadBaseMeta } from "@/tools/recall/services/api";
import {
  parseRecallPlaceholder,
  RECALL_PLACEHOLDER_MAX_LIMIT,
  serializeRecallPlaceholder,
  type RecallPlaceholder,
} from "@/shared/chat/retrieval/recall-placeholder";
import { normalizeStaticRecallEntries } from "@/shared/recall/static-entries";
import type { RecallEntryIndexItem } from "@/shared/recall/types/recall-collection";

const props = defineProps<{
  /** 当前选中的占位符文本，用于编辑模式 */
  value?: string;
}>();

const emit = defineEmits<{
  (e: "insert", value: string): void;
  (e: "cancel"): void;
}>();

const recallStore = useRecallCollectionStore();

// ─── 默认值常量 ───
const DEFAULT_MIN_SCORE = 0.3;
const DEFAULT_MODE = "always";

// ─── 表单数据 ───
const form = ref<Partial<RecallPlaceholder>>({
  collection: "",
  limit: undefined,
  minScore: DEFAULT_MIN_SCORE,
  when: DEFAULT_MODE,
  gateTags: [],
});

// ─── 辅助字段 ───
const turnInterval = ref(1);

// static 模式相关
const staticType = ref<"all" | "select">("select");
const staticRecallEntries = ref<RecallEntryIndexItem[]>([]);
const selectedEntryIds = ref<string[]>([]);
const manualIds = ref("");
const loadingEntries = ref(false);
const entryFilterText = ref("");

const collection = computed({
  get: () => form.value.collection || "",
  set: (id: string | undefined) => {
    const next = id || "";
    if (next === collection.value) return;
    selectedEntryIds.value = [];
    manualIds.value = "";
    form.value.collection = next;
  },
});

function resetModeParams() {
  form.value.gateTags = [];
  turnInterval.value = 1;
  staticType.value = "select";
  selectedEntryIds.value = [];
  manualIds.value = "";
}

const isEdit = computed(() => !!props.value);

// 获取所有已知标签用于建议
const allTags = computed(() => recallStore.globalStats.allDiscoveredTags || []);

// 过滤后的条目列表
const filteredEntries = computed(() => {
  if (!entryFilterText.value) return staticRecallEntries.value;
  const keyword = entryFilterText.value.toLowerCase();
  return staticRecallEntries.value.filter(
    (e) =>
      e.key.toLowerCase().includes(keyword) ||
      (e.summary && e.summary.toLowerCase().includes(keyword)) ||
      e.tags.some((t) => t.toLowerCase().includes(keyword))
  );
});

/**
 * el-select 自定义过滤方法
 */
const filterEntries = (val: string) => {
  entryFilterText.value = val;
};

watch(
  () =>
    form.value.when === "static" && staticType.value === "select"
      ? collection.value
      : "",
  async (id, _, onCleanup) => {
    staticRecallEntries.value = [];
    entryFilterText.value = "";
    loadingEntries.value = Boolean(id);
    if (!id) return;

    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    try {
      const meta = await loadBaseMeta(id);
      if (!stale) {
        staticRecallEntries.value =
          meta?.entries.filter((entry) => entry.enabled) ?? [];
      }
    } catch {
      if (!stale) staticRecallEntries.value = [];
    } finally {
      if (!stale) loadingEntries.value = false;
    }
  }
);

/**
 * 解析传入的占位符
 */
const parseValue = (val: string) => {
  if (!val) return;

  const match = val.match(/【recall(?:::[^【】]*)?】/);

  if (match) {
    const params = parseRecallPlaceholder(match[0], 0);
    resetModeParams();
    form.value = {
      collection: params.collection || "",
      limit: params.limit,
      minScore: params.minScore ?? DEFAULT_MIN_SCORE,
      when: params.when || DEFAULT_MODE,
      gateTags: params.gateTags || [],
    };

    // 同步辅助字段
    if (params.when === "turn" && params.everyTurns) {
      turnInterval.value = params.everyTurns;
    } else if (params.when === "static" && params.entries) {
      if (
        params.entries.length === 1 &&
        params.entries[0].toLowerCase() === "all"
      ) {
        staticType.value = "all";
      } else {
        staticType.value = "select";
        selectedEntryIds.value = normalizeStaticRecallEntries(params.entries);
      }
    }
  }
};

onMounted(() => {
  if (recallStore.bases.length === 0) {
    recallStore.init();
  }
  if (props.value) {
    parseValue(props.value);
  }
});

watch(
  () => props.value,
  (newVal) => {
    if (newVal) parseValue(newVal);
  }
);

const manualEntryIds = computed(() =>
  manualIds.value
    .split(/[\n,，]/)
    .map((id) => id.trim())
    .filter(Boolean)
);

const resolvedStaticParams = computed(() =>
  staticType.value === "all"
    ? ["all"]
    : [...new Set([...selectedEntryIds.value, ...manualEntryIds.value])]
);

const missingParameter = computed(() => {
  if (
    form.value.when === "gate" &&
    !form.value.gateTags?.some((tag) => tag.trim())
  )
    return "请填写触发标签";
  if (form.value.when === "static" && staticType.value === "select") {
    const entries = resolvedStaticParams.value;
    if (!entries.length) return "请选择要注入的条目或填写条目 ID";
    if (
      (entries.length === 1 && entries[0].toLowerCase() === "all") ||
      normalizeStaticRecallEntries(entries).length !== entries.length
    )
      return "请检查填写的条目 ID";
  }
  if (form.value.when === "turn" && !turnInterval.value)
    return "请填写轮次间隔";
  return "";
});

const generatedPlaceholder = computed(() => {
  const when = form.value.when || DEFAULT_MODE;
  return serializeRecallPlaceholder({
    collection: form.value.collection || undefined,
    limit: when === "static" ? undefined : form.value.limit,
    minScore: when === "static" ? undefined : form.value.minScore,
    when,
    gateTags:
      when === "gate"
        ? form.value.gateTags?.filter((tag) => tag.trim())
        : undefined,
    everyTurns: when === "turn" ? turnInterval.value : undefined,
    entries: when === "static" ? resolvedStaticParams.value : undefined,
  });
});

const handleInsert = () => {
  emit("insert", generatedPlaceholder.value);
};
</script>

<style scoped>
.kb-placeholder-editor {
  padding: 4px;
}

.full-width {
  width: 100%;
}

.item-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.4;
  margin-top: 4px;
}

.unit {
  margin-left: 8px;
  color: var(--el-text-color-secondary);
}

.slider-container {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}

.slider-container :deep(.el-slider) {
  flex: 1;
}

.slider-value {
  font-family: var(--el-font-family-mono);
  font-size: 13px;
  color: var(--el-color-primary);
  min-width: 32px;
}

.entry-select {
  margin-top: 8px;
}

.entry-option {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 0;
}

.entry-key {
  font-size: 13px;
  font-weight: 500;
}

.entry-summary {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.manual-collapse {
  margin-top: 8px;
  border: none;
}

.manual-collapse :deep(.el-collapse-item__header) {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  height: 28px;
  line-height: 28px;
  background: transparent;
  border: none;
}

.manual-collapse :deep(.el-collapse-item__wrap) {
  border: none;
  background: transparent;
}

.manual-collapse :deep(.el-collapse-item__content) {
  padding-bottom: 0;
}

.preview-section {
  margin-top: 24px;
  padding: 12px;
  background-color: var(--input-bg);
  border-radius: 6px;
  border: 1px dashed var(--border-color);
}

.preview-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
}

.preview-code {
  display: block;
  font-family: var(--el-font-family-mono);
  font-size: 13px;
  color: var(--el-color-primary);
  word-break: break-all;
  user-select: all;
}

.actions {
  margin-top: 24px;
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
