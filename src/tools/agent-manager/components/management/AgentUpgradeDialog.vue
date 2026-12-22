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

<script setup lang="ts">
import {
  assertAgentExchange,
  isAgentExportType,
  readAgentAssetExchange,
  type AgentAssetExchangeMetadata,
} from "@/shared/agents/exchange-format";
import type { AgentDirectory } from "../../services/readAgentFile";
import type { BundledWorldbook } from "../../types/agentImportExport";
import { readAgentSchemaVersion } from "@/shared/agents/agent-schema";
import { clearExchangeMetadata } from "@/shared/agents/exchange-policy";
import { ref, shallowRef, computed, watch } from "vue";
import {
  Upload,
  Document,
  Refresh,
  Warning,
  FolderOpened,
  Files,
} from "@element-plus/icons-vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import DropZone from "@/components/common/DropZone.vue";
import { customMessage } from "@/utils/customMessage";
import type { ChatAgent } from "../../../../shared/agents/types";
import { useAgentStore } from "../../stores/agentStore";
import { useWorldbookStore } from "@/tools/st-worldbook-manager/stores/worldbookStore";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import jsYaml from "js-yaml";
import { open } from "@/platform/native/dialog";
import { readFile, readDir } from "@/platform/native/fs";
import { importAgentsInBackground } from "../../services/agentImportClient";
import type { JsonValue } from "@/shared/runtime/tools";

const logger = createModuleLogger("llm-chat/AgentUpgradeDialog");
const errorHandler = createModuleErrorHandler("llm-chat/AgentUpgradeDialog");

// ========== Props & Emits ==========
const props = defineProps<{
  visible: boolean;
  agent: ChatAgent;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "upgraded"): void;
}>();

// ========== Stores ==========
const agentStore = useAgentStore();
const worldbookStore = useWorldbookStore();

// ========== 响应式状态 ==========
const importText = ref("");
const upgradeStrategy = ref<"merge" | "overwrite">("merge");
interface UpgradeSource {
  config: Partial<ChatAgent> & AgentAssetExchangeMetadata;
  assets: Record<string, ArrayBuffer>;
  books: BundledWorldbook[];
  embedded?: unknown;
  path?: string;
  warnings?: string[];
}
const sources = shallowRef<UpgradeSource[]>([]);
const selectedIndex = ref<number>();
const selectedSource = computed(() =>
  selectedIndex.value === undefined
    ? undefined
    : sources.value[selectedIndex.value]
);
const parsedConfig = computed(() => selectedSource.value?.config);
const parsedAssets = computed(() => selectedSource.value?.assets ?? {});
function setSources(items: UpgradeSource[]) {
  sources.value = items;
  selectedIndex.value = items.length === 1 ? 0 : undefined;
}
const parseError = ref<string | null>(null);
const isParsing = ref(false);
const isImporting = ref(false);
let requestGeneration = 0;
watch(
  () => [props.visible, props.agent.id],
  () => {
    requestGeneration++;
    setSources([]);
    importText.value = "";
    isParsing.value = false;
    parseError.value = null;
    isImporting.value = false;
  }
);

// A pasted partial configuration is valid for upgrades even without an exchange envelope.
function parseTextConfig(text: string) {
  importText.value = text;
  setSources([]);
  parseError.value = null;
  if (!text.trim()) return;
  try {
    const data = text.trimStart().startsWith("{")
      ? JSON.parse(text)
      : jsYaml.load(text);
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw Error("无效的配置文件格式");
    const wrapped = isAgentExportType(data.type);
    if (wrapped) assertAgentExchange(data);
    const agents: unknown[] = wrapped ? data.agents : [data];
    setSources(
      agents.map((value) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw Error("导出包中的智能体配置无效");
        const config = { ...value } as Partial<ChatAgent> & {
          bundledWorldbooks?: BundledWorldbook[];
        };
        readAgentSchemaVersion(config);
        readAgentAssetExchange(config);
        const books = config.bundledWorldbooks ?? [];
        if (!Array.isArray(books)) throw Error("随包世界书格式无效");
        clearExchangeMetadata(config);
        return {
          config,
          assets: {},
          books: books.filter((b) => b.content),
          warnings: books
            .filter((b) => !b.content)
            .map((b) => `请从完整目录导入世界书：${b.name}`),
        };
      })
    );
  } catch (error) {
    parseError.value = (error as Error).message;
  }
}

async function handleFileUpload(input: File | File[] | AgentDirectory) {
  const generation = ++requestGeneration;
  setSources([]);
  isParsing.value = true;
  parseError.value = null;
  const items = Array.isArray(input) ? input : [input];
  try {
    const first = items[0];
    if (
      items.length === 1 &&
      "text" in first &&
      /\.(json|ya?ml)$/i.test(first.name)
    ) {
      const text = await first.text();
      if (generation === requestGeneration) parseTextConfig(text);
      return;
    }
    importText.value = items.map((f) => f.name).join(", ");
    const result = await agentStore.preflightImportAgents(input, "update");
    if (generation !== requestGeneration) return;
    if (!result.agents.length) throw Error("未在文件中找到有效的智能体配置");
    setSources(
      result.agents.map((config) => {
        const key = config.id!;
        return {
          config,
          assets: result.assets[key] ?? {},
          books: result.bundledWorldbooks?.[key] ?? [],
          embedded: result.embeddedWorldbooks?.[key],
          path: result.sourceMeta?.[key]?.originalPath,
          warnings: result.sourceMeta?.[key]?.warnings,
        };
      })
    );
  } catch (error) {
    if (generation === requestGeneration)
      parseError.value = (error as Error).message;
  } finally {
    if (generation === requestGeneration) isParsing.value = false;
  }
}

/** Index paths first. Only selected configuration members, referenced media and books are read. */
async function collectDirectory(root: string): Promise<AgentDirectory> {
  const members: AgentDirectory["members"] = new Map();
  async function visit(prefix: string) {
    for (const entry of await readDir(`${root}/${prefix}`)) {
      if (
        entry.isSymlink ||
        (entry.name.startsWith(".") && entry.name !== ".thumbnails")
      )
        continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory) {
        // Only package roots and resource trees can own members of a folder export.
        if (!prefix || /(^|\/)(assets|worldbooks)(\/|$)/.test(relative))
          await visit(relative + "/");
      } else if (entry.isFile)
        members.set(
          relative,
          async () =>
            new Uint8Array(await readFile(`${root}/${relative}`)).buffer
        );
    }
  }
  await visit("");
  return { name: root.split(/[/\\]/).pop() || "所选目录", members };
}

// ========== 用户交互处理 ==========

const handlePathsDropped = async (paths: string[]) => {
  if (!paths || paths.length === 0) return;
  try {
    const files = await Promise.all(
      paths.map(async (path) => {
        const content = await readFile(path);
        const name = path.split(/[/\\]/).pop() || "unnamed";
        return new File([content], name);
      })
    );
    handleFileUpload(files);
  } catch (error) {
    logger.error("处理拖放文件失败", error as Error);
    customMessage.error("读取拖放文件失败");
  }
};

const handleSelectFile = async () => {
  try {
    const selected = await open({
      multiple: true,
      filters: [
        {
          name: "智能体配置",
          extensions: ["json", "yaml", "yml", "zip", "png"],
        },
      ],
    });

    if (!selected) return;

    const paths = Array.isArray(selected) ? selected : [selected];
    const files = await Promise.all(
      paths.map(async (path) => {
        const content = await readFile(path);
        const name = path.split(/[/\\]/).pop() || "unnamed";
        return new File([content], name);
      })
    );
    handleFileUpload(files);
  } catch (error) {
    logger.error("选择文件失败", error as Error);
  }
};

const handleSelectDirectory = async () => {
  try {
    const selected = await open({ directory: true, multiple: false });
    if (!selected) return;

    isParsing.value = true;
    setSources([]);
    const generation = ++requestGeneration;
    const directory = await collectDirectory(selected as string);
    if (generation === requestGeneration) await handleFileUpload(directory);
  } catch (error) {
    parseError.value = (error as Error).message;
    logger.error("选择目录失败", error as Error);
    isParsing.value = false;
  }
};
// ========== 后台覆盖任务 ==========
const handleConfirm = async () => {
  if (!parsedConfig.value || isImporting.value || isParsing.value) return;
  const generation = ++requestGeneration,
    id = props.agent.id;
  const config = JSON.parse(JSON.stringify(parsedConfig.value)) as Record<
    string,
    JsonValue
  >;
  const assets = parsedAssets.value,
    strategy = upgradeStrategy.value;
  const books = [
    ...(selectedSource.value?.embedded
      ? [
          {
            content: selectedSource.value?.embedded as JsonValue,
            normalize: true,
          },
        ]
      : []),
    ...(selectedSource.value?.books ?? [])
      .filter((book) => book.content)
      .map((book) => ({
        name: book.name,
        content: book.content as unknown as JsonValue,
        normalize: false,
      })),
  ];
  const baseline = props.agent.repositoryRevision;
  isImporting.value = true;
  try {
    const current = await agentStore.loadAgentDetails(id);
    if (!current?.repositoryRevision)
      throw Error("目标智能体已变化，请重新加载后再覆盖");
    await importAgentsInBackground([
      {
        mode: strategy,
        config,
        assets,
        worldbooks: books,
        target: { id, revision: baseline ?? current.repositoryRevision },
      },
    ]);
    if (generation === requestGeneration) {
      customMessage.success("智能体配置覆盖成功");
      emit("upgraded");
      handleClose();
    }
  } catch (error) {
    if (generation === requestGeneration) errorHandler.error(error, "升级失败");
    else logger.warn("后台覆盖任务已结束，当前窗口已切换", { error });
  } finally {
    await Promise.allSettled([
      agentStore.loadAgents(),
      worldbookStore.loadWorldbooks(),
    ]);
    if (generation === requestGeneration) isImporting.value = false;
  }
};

/** 关闭对话框并重置状态 */
const handleClose = () => {
  requestGeneration++;
  isImporting.value = false;
  emit("update:visible", false);
  importText.value = "";
  setSources([]);
  parseError.value = null;
  isParsing.value = false;
};

// ========== 计算属性 ==========

/** 预览信息 */
const previewInfo = computed(() => {
  const config = parsedConfig.value;
  if (!config) return null;

  return {
    name: [
      config.displayName || config.name || "未命名配置",
      config.assetNamespace?.shortId,
    ]
      .filter(Boolean)
      .join(" · "),
    libraries: config.assetDependencies
      ?.map(
        (item) =>
          [item.name, item.shortId].filter(Boolean).join(" · ") || "未知角色"
      )
      .join("、"),
    agentVersion: config.agentVersion,
    presetCount: config.presetMessages?.length || 0,
    hasParams: !!config.parameters,
    hasRules: !!config.llmThinkRules?.length,
    hasRegex: !!config.regexConfig?.presets?.some(
      (p) => (p.rules?.length ?? 0) > 0
    ),
    hasIcon: !!config.icon,
    worldbookCount:
      (selectedSource.value?.books.length ?? 0) +
      Number(!!selectedSource.value?.embedded),
    assetCount: config.assets?.length || 0,
  };
});
</script>

<template>
  <BaseDialog
    :modelValue="visible"
    @update:modelValue="emit('update:visible', $event)"
    title="覆盖智能体配置"
    width="800px"
  >
    <div class="upgrade-container">
      <div
        class="agent-target-info aio-callout aio-callout--primary aio-callout--nested"
      >
        <span class="label">正在覆盖：</span>
        <span class="name">{{
          [agent.displayName || agent.name, agent.shortId]
            .filter(Boolean)
            .join(" · ")
        }}</span>
        <span class="version-tag" v-if="agent.agentVersion"
          >v{{ agent.agentVersion }}</span
        >
      </div>

      <DropZone
        class="import-area"
        v-loading="isParsing"
        element-loading-text="正在解析配置..."
        :multiple="true"
        :accept="['.json', '.yaml', '.yml', '.zip', '.png', '.jpg', '.jpeg']"
        emit-files
        prefer-file-objects
        @files-dropped="handleFileUpload"
        @drop="handlePathsDropped"
        bare
      >
        <template #default="{ dragging }">
          <div class="import-area-inner" :class="{ 'is-dragging': dragging }">
            <el-input
              :model-value="importText"
              :disabled="isParsing || isImporting"
              @update:model-value="parseTextConfig"
              type="textarea"
              :rows="8"
              placeholder="在此粘贴 JSON/YAML 配置内容，或将配置文件拖入此处..."
              resize="none"
            />
            <div class="upload-hint" v-if="!importText && !isParsing">
              <el-icon><Upload /></el-icon>
              <span>支持拖拽文件上传</span>
            </div>
            <div class="import-actions">
              <el-button :icon="Files" @click="handleSelectFile" size="small"
                >选择文件</el-button
              >
              <el-button
                :icon="FolderOpened"
                @click="handleSelectDirectory"
                size="small"
              >
                选择目录
              </el-button>
            </div>
          </div>
        </template>
      </DropZone>

      <div v-if="parseError" class="error-msg">
        <el-icon><Warning /></el-icon>
        {{ parseError }}
      </div>

      <el-select
        v-if="sources.length > 1"
        v-model="selectedIndex"
        aria-label="选择来源智能体"
        placeholder="请选择用于覆盖的智能体"
        :disabled="isImporting"
      >
        <el-option
          v-for="(source, index) in sources"
          :key="index"
          :value="index"
          :label="`${index + 1}. ${source.config.displayName || source.config.name || '未命名配置'}${source.path ? ' · ' + source.path : ''}`"
        />
      </el-select>
      <div v-if="selectedSource?.warnings?.length" class="error-msg">
        {{ selectedSource.warnings.join("；") }}
      </div>
      <div v-if="previewInfo" class="preview-section">
        <div class="section-title">配置预览</div>
        <p v-if="previewInfo.libraries">
          外部素材：{{
            previewInfo.libraries
          }}。覆盖后沿用本机授权，可在「角色资产」中调整。
        </p>
        <div class="preview-grid">
          <div class="preview-item">
            <span class="p-label">来源名称:</span>
            <span class="p-value">{{ previewInfo.name }}</span>
          </div>
          <div class="preview-item" v-if="previewInfo.agentVersion">
            <span class="p-label">配置版本:</span>
            <span class="p-value">
              <el-tag size="small" type="info">{{
                previewInfo.agentVersion
              }}</el-tag>
            </span>
          </div>
          <div class="preview-item">
            <span class="p-label">预设消息:</span>
            <span class="p-value">{{ previewInfo.presetCount }} 条</span>
          </div>
          <div class="preview-item">
            <span class="p-label">包含参数:</span>
            <span class="p-value">{{
              previewInfo.hasParams ? "是" : "否"
            }}</span>
          </div>
          <div class="preview-item">
            <span class="p-label">思考规则:</span>
            <span class="p-value">{{
              previewInfo.hasRules ? "是" : "否"
            }}</span>
          </div>
          <div class="preview-item">
            <span class="p-label">世界书引用:</span>
            <span class="p-value">{{
              previewInfo.worldbookCount > 0
                ? `${previewInfo.worldbookCount} 个`
                : "无"
            }}</span>
          </div>
          <div class="preview-item">
            <span class="p-label">私有资产:</span>
            <span class="p-value">
              <template v-if="Object.keys(parsedAssets).length > 0">
                {{ Object.keys(parsedAssets).length }} 个文件
              </template>
              <template v-else-if="previewInfo.assetCount">
                {{ previewInfo.assetCount }} 项引用（仅配置）
              </template>
              <template v-else-if="previewInfo.hasIcon"> 仅外部引用 </template>
              <template v-else>无</template>
            </span>
          </div>
        </div>
      </div>

      <div class="strategy-section">
        <div class="section-title">覆盖策略</div>
        <el-radio-group v-model="upgradeStrategy">
          <el-radio-button value="merge">
            <div class="radio-content">
              <el-icon><Refresh /></el-icon>
              <span>深度合并</span>
            </div>
          </el-radio-button>
          <el-radio-button value="overwrite">
            <div class="radio-content">
              <el-icon><Document /></el-icon>
              <span>完全替换</span>
            </div>
          </el-radio-button>
        </el-radio-group>
        <div class="strategy-hint">
          {{
            upgradeStrategy === "merge"
              ? "保留当前名称、头像和模型，更新提示词、参数、规则与资产。"
              : "采用导入配置并补全默认项，模型字段留空时沿用当前值，保留身份与使用记录。"
          }}
        </div>
      </div>
    </div>

    <template #footer>
      <el-button @click="handleClose">取消</el-button>
      <el-button
        type="primary"
        :disabled="!parsedConfig || isImporting || isParsing"
        :loading="isImporting"
        @click="handleConfirm"
      >
        确认覆盖
      </el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.upgrade-container {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.agent-target-info .label {
  font-size: 13px;
  color: var(--text-color-secondary);
}

.agent-target-info .name {
  font-weight: bold;
  color: var(--el-color-primary);
}

.version-tag {
  margin-left: 8px;
  font-size: 11px;
  padding: 1px 6px;
  background: var(--el-color-primary);
  color: white;
  border-radius: 10px;
  vertical-align: middle;
}

.import-area {
  position: relative;
  border-radius: 8px;
  transition: all 0.3s;
}

.import-area-inner {
  position: relative;
  border: 1px dashed var(--border-color);
  border-radius: 8px;
  transition: all 0.3s;
}

.import-area-inner.is-dragging {
  border-color: var(--el-color-primary);
  background: rgba(var(--el-color-primary-rgb), 0.1);
}

.import-actions {
  position: absolute;
  bottom: 8px;
  right: 8px;
  display: flex;
  gap: 8px;
}

.upload-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--text-color-light);
  pointer-events: none;
}

.upload-hint .el-icon {
  font-size: 32px;
}

.file-input {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

.error-msg {
  color: var(--el-color-danger);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 4px;
}

.preview-section,
.strategy-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.section-title {
  font-size: 14px;
  font-weight: bold;
  color: var(--text-color);
}

.preview-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 12px;
  background: var(--card-bg);
  border-radius: 6px;
  border: var(--border-width) solid var(--border-color);
}

.preview-item {
  font-size: 13px;
}

.p-label {
  color: var(--text-color-secondary);
  margin-right: 8px;
}

.p-value {
  color: var(--text-color);
}

.radio-content {
  display: flex;
  align-items: center;
  gap: 6px;
}

.strategy-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.5;
}
</style>
