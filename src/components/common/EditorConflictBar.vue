<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessageBox } from "element-plus";
import { TriangleAlert, ChevronDown } from "lucide-vue-next";
import type { EditorConflict } from "@/utils/editorConflict";
const props = defineProps<{
  conflict: EditorConflict;
  busy?: boolean;
  reloadTestId?: string;
}>();
const emit = defineEmits<{ reload: []; keep: []; retry: [] }>();
const expanded = ref(false);
const confirming = ref(false);
const count = computed(
  () => props.conflict.differences.filter((d) => d.conflict).length
);
const title = computed(() =>
  props.conflict.source === "file"
    ? "配置文件已在外部修改"
    : "其他窗口已保存新内容"
);
const labels: Record<string, string> = {
  name: "名称",
  displayName: "显示名称",
  content: "档案内容",
  description: "描述",
  icon: "头像",
  avatarHistory: "历史头像",
  portraitAsset: "立绘",
  enabled: "启用状态",
  richTextStyleBehavior: "样式来源",
  richTextStyleOptions: "渲染样式",
  regexConfig: "正则规则",
  worldbookIds: "世界书",
  quickActionSetIds: "快捷操作",
  profileId: "模型渠道",
  modelId: "模型",
  parameters: "模型参数",
  userProfileId: "绑定档案",
  presetMessages: "预设消息",
  presetGroups: "预设分组",
  presetSources: "预设来源",
  greetings: "开局消息",
  defaultGreetingId: "默认开局",
  assets: "角色素材",
  assetGroups: "素材分组",
  assetImageAccess: "图片授权",
  toolCallConfig: "工具配置",
  subAgentConfig: "子智能体",
  knowledgeAccess: "知识库",
  extensionConfig: "扩展配置",
  visualGuideline: "视觉指引",
  tags: "标签",
  category: "分类",
  agentVersion: "角色版本",
  variableConfig: "变量",
  moduleConfig: "模块设置",
  worldbookSettings: "世界书设置",
  interactionConfig: "交互设置",
  llmThinkRules: "思考规则",
  recallConfig: "记忆配置",
  recallSettings: "记忆设置",
  virtualTimeConfig: "虚拟时间",
  displayPresetCount: "预设显示数量",
  defaultToolCallCollapsed: "工具默认折叠",
  streamEffect: "流式效果",
};
function display(value: unknown) {
  if (value == null || value === "") return "（未设置）";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}
async function confirm(action: "keep" | "reload") {
  if (props.busy || confirming.value) return;
  const shown = props.conflict;
  confirming.value = true;
  const reload = action === "reload";
  try {
    await ElMessageBox.confirm(
      reload
        ? "重新加载会用最新内容替换当前草稿，确定继续吗？"
        : count.value
          ? "有分歧的字段将采用你的版本，其他改动会一起保留。确定保存吗？"
          : "将合并最新内容和你的修改并保存，确定继续吗？",
      reload ? "重新加载" : "合并保存",
      {
        lockScroll: false,
        type: "warning",
        cancelButtonText: "取消",
        confirmButtonText: reload ? "重新加载" : "确认保存",
      }
    );
    if (shown !== props.conflict || props.busy) return;
    if (reload) emit("reload");
    else emit("keep");
  } catch {
    /* Cancel keeps the draft. */
  } finally {
    confirming.value = false;
  }
}
</script>
<template>
  <section class="editor-conflict" aria-label="处理保存冲突">
    <div class="conflict-row">
      <div class="summary" role="status">
        <TriangleAlert :size="16" aria-hidden="true" /><span>{{
          conflict.error ||
          `${title}，${count ? `${count} 项修改有分歧` : "当前草稿已保留"}`
        }}</span>
      </div>
      <div class="actions">
        <el-button
          v-if="conflict.error"
          size="small"
          :loading="busy"
          @click="emit('retry')"
          >重试</el-button
        >
        <template v-else>
          <el-button
            v-if="conflict.differences.length"
            size="small"
            text
            :aria-expanded="expanded"
            @click="expanded = !expanded"
            >{{ expanded ? "收起差异" : "查看差异"
            }}<ChevronDown :size="14" :class="{ open: expanded }"
          /></el-button>
          <el-button
            size="small"
            :data-testid="reloadTestId"
            :disabled="busy || confirming"
            @click="confirm('reload')"
            >重新加载</el-button
          >
          <el-button
            size="small"
            type="primary"
            :disabled="busy || confirming"
            @click="confirm('keep')"
            >{{ count ? "保留我的修改" : "合并保存" }}</el-button
          >
        </template>
      </div>
    </div>
    <div v-if="expanded && !conflict.error" class="differences">
      <div class="columns heading">
        <span>我的草稿</span
        ><span>{{ conflict.source === "file" ? "外部文件" : "最新内容" }}</span>
      </div>
      <div
        v-for="row in conflict.differences"
        :key="row.key"
        class="difference"
      >
        <div class="field">
          {{ labels[row.key] || "其他设置"
          }}<span :class="{ warn: row.conflict }">{{
            row.conflict
              ? "两边都修改了"
              : row.local
                ? "仅我修改"
                : "仅对方修改"
          }}</span>
        </div>
        <div class="columns">
          <pre>{{ display(row.mine) }}</pre>
          <pre>{{ display(row.latest) }}</pre>
        </div>
      </div>
    </div>
  </section>
</template>
<style scoped>
.editor-conflict {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
  flex-shrink: 0;
  color: var(--el-text-color-primary);
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 40%, transparent);
  border-radius: var(--el-border-radius-base);
  background: color-mix(in srgb, var(--el-color-warning) 8%, transparent);
  font-size: 13px;
  text-align: left;
}
.conflict-row,
.summary,
.actions,
.field {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.conflict-row {
  justify-content: space-between;
  padding: 9px 12px;
}
.summary {
  flex: 1 1 210px;
  flex-wrap: nowrap;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.summary svg,
.warn {
  color: var(--el-color-warning);
  flex: none;
}
.actions .el-button {
  margin: 0;
}
.open {
  transform: rotate(180deg);
}
.differences {
  max-height: min(32vh, 360px);
  overflow: auto;
  padding: 0 12px 12px;
  overscroll-behavior: contain;
}
.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.heading {
  position: sticky;
  top: 0;
  background: var(--el-bg-color);
  padding: 6px 8px;
  font-weight: 600;
}
.field {
  padding: 8px 0 5px;
  font-weight: 500;
}
.field span {
  font-size: 12px;
  opacity: 0.85;
}
pre {
  font: inherit;
  line-height: 1.55;
  margin: 0;
  padding: 8px;
  background: var(--input-bg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
