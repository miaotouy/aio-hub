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
  <div class="macro-debug-view">
    <el-alert
      v-if="!hasMacros"
      title="未检测到宏"
      type="info"
      :closable="false"
      show-icon
    >
      此消息中没有使用任何宏表达式
    </el-alert>

    <div v-else class="macro-debug-content">
      <!-- 宏统计信息 -->
      <div class="macro-stats">
        <InfoCard title="宏执行概览">
          <el-descriptions :column="2" :border="true" size="small">
            <el-descriptions-item label="宏总数">
              {{ macroResult?.macroCount || 0 }}
            </el-descriptions-item>
            <el-descriptions-item label="去重后数量">
              {{ uniqueDetectedMacros.length }}
            </el-descriptions-item>
          </el-descriptions>
        </InfoCard>
      </div>

      <!-- 检测到的宏列表 -->
      <div v-if="uniqueDetectedMacros.length > 0" class="detected-macros">
        <InfoCard title="检测到的宏">
          <el-table
            :data="uniqueDetectedMacros"
            table-layout="fixed"
            stripe
            size="small"
          >
            <el-table-column prop="name" label="宏名称" width="140">
              <template #default="{ row }">
                <el-tag effect="plain" class="macro-name-tag">
                  <span class="macro-name">{{ row.name }}</span>
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column label="参数" min-width="120">
              <template #default="{ row }">
                <div v-if="row.args && row.args.length > 0" class="args-list">
                  <el-tag
                    v-for="(arg, index) in row.args.slice(0, 2)"
                    :key="index"
                    size="small"
                    type="info"
                    effect="light"
                  >
                    <span class="arg-value">{{
                      formatMacroPreview(arg, 40)
                    }}</span>
                  </el-tag>
                  <span v-if="row.args.length > 2" class="args-more">
                    +{{ row.args.length - 2 }}
                  </span>
                </div>
                <span v-else class="no-args">-</span>
              </template>
            </el-table-column>

            <el-table-column label="预览值" min-width="150">
              <template #default="{ row }">
                <span
                  v-if="macroPreviews[row.fullMatch] !== undefined"
                  class="preview-value"
                >
                  {{ formatMacroPreview(macroPreviews[row.fullMatch]) }}
                </span>
                <span v-else class="preview-loading">
                  <el-icon class="is-loading"><Loading /></el-icon>
                </span>
              </template>
            </el-table-column>

            <el-table-column
              prop="count"
              label="次数"
              width="70"
              :align="'center'"
            />

            <el-table-column label="完整表达式" min-width="160">
              <template #default="{ row }">
                <code class="macro-code cell-preview">{{
                  formatMacroPreview(row.fullMatch)
                }}</code>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="100" align="center">
              <template #default="{ row }">
                <el-button
                  link
                  type="primary"
                  size="small"
                  @click="showMacroDetail(row)"
                >
                  展开查看
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </InfoCard>
      </div>

      <!-- 宏替换差异视图 -->
      <div v-if="messageResults.length > 0" class="macro-diff-view">
        <InfoCard title="宏替换结果对比">
          <template #header-extra>
            <div class="diff-controls">
              <el-button
                link
                type="primary"
                size="small"
                @click="toggleAllContext"
              >
                {{ allContextExpanded ? "收起未变行" : "展开全部" }}
              </el-button>
            </div>
          </template>

          <div class="messages-diff-list">
            <el-collapse v-model="activeMessageNames">
              <el-collapse-item
                v-for="(msgResult, msgIndex) in messageResults"
                :key="msgIndex"
                :name="msgIndex"
                :disabled="!msgResult.hasChanges && !msgResult.hasMacros"
              >
                <template #title>
                  <div class="message-diff-header">
                    <span class="role-tag" :class="msgResult.role">{{
                      msgResult.role.toUpperCase()
                    }}</span>
                    <span v-if="msgResult.name" class="message-name">{{
                      msgResult.name
                    }}</span>
                    <span class="diff-status">
                      <el-tag
                        v-if="msgResult.hasChanges"
                        size="small"
                        type="warning"
                        effect="plain"
                        >已修改</el-tag
                      >
                      <el-tag
                        v-else-if="msgResult.hasMacros"
                        size="small"
                        type="info"
                        effect="plain"
                        >含宏 (未变)</el-tag
                      >
                      <span v-else class="no-change-text">无宏且无变化</span>
                    </span>
                  </div>
                </template>

                <div class="diff-container">
                  <div
                    v-for="(hunk, index) in msgResult.diffHunks"
                    :key="index"
                    class="diff-hunk"
                  >
                    <!-- 差异块头部（折叠的上下文） -->
                    <div
                      v-if="hunk.isCollapsed"
                      class="hunk-divider"
                      @click.stop="toggleHunk(msgIndex, index)"
                    >
                      <el-icon><MoreFilled /></el-icon>
                      <span>展开 {{ hunk.lines.length }} 行未变化内容</span>
                    </div>

                    <!-- 差异块内容 -->
                    <div v-else class="hunk-content">
                      <!-- 允许折叠的展开块提供一个收起按钮 -->
                      <div
                        v-if="!hunk.isChangeHunk && !hunk.hasMacro"
                        class="hunk-divider is-expanded"
                        @click.stop="toggleHunk(msgIndex, index)"
                        title="收起未变化内容"
                      >
                        <el-icon><MoreFilled /></el-icon>
                        <span>收起 {{ hunk.lines.length }} 行内容</span>
                      </div>

                      <div
                        v-for="(line, lineIndex) in hunk.lines"
                        :key="lineIndex"
                        class="diff-line"
                        :class="{
                          'is-added': line.type === 'add',
                          'is-removed': line.type === 'remove',
                          'is-context': line.type === 'context',
                        }"
                      >
                        <div class="line-number">
                          <span v-if="line.oldLineNo">{{
                            line.oldLineNo
                          }}</span>
                          <span v-else>&nbsp;</span>
                        </div>
                        <div class="line-number">
                          <span v-if="line.newLineNo">{{
                            line.newLineNo
                          }}</span>
                          <span v-else>&nbsp;</span>
                        </div>
                        <div class="line-content">
                          <template v-if="line.parts">
                            <span
                              v-for="(part, pIndex) in line.parts"
                              :key="pIndex"
                              :class="{
                                'word-added': part.added,
                                'word-removed': part.removed,
                              }"
                              >{{ part.value }}</span
                            >
                          </template>
                          <template v-else>
                            {{ line.content }}
                          </template>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div
                    v-if="msgResult.diffHunks.length === 0"
                    class="no-changes"
                  >
                    内容无变化
                  </div>
                </div>
              </el-collapse-item>
            </el-collapse>
          </div>
        </InfoCard>
      </div>
    </div>

    <BaseDialog
      v-model="macroDetailVisible"
      title="宏详情"
      width="800px"
      destroy-on-close
    >
      <template #content>
        <div v-if="selectedMacro" class="macro-detail">
          <section class="macro-detail-section">
            <h4>宏名称</h4>
            <pre class="macro-detail-text">{{ selectedMacro.name }}</pre>
          </section>
          <section class="macro-detail-section">
            <h4>参数</h4>
            <ol v-if="selectedMacro.args.length" class="macro-detail-args">
              <li v-for="(arg, index) in selectedMacro.args" :key="index">
                <pre class="macro-detail-text">{{ arg }}</pre>
              </li>
            </ol>
            <span v-else class="no-args">无参数</span>
          </section>
          <section class="macro-detail-section">
            <h4>预览值</h4>
            <pre
              v-if="macroPreviews[selectedMacro.fullMatch] !== undefined"
              class="macro-detail-text"
              >{{ macroPreviews[selectedMacro.fullMatch] }}</pre>
            <span v-else class="preview-loading">正在计算预览值...</span>
          </section>
          <section class="macro-detail-section">
            <h4>完整表达式</h4>
            <pre class="macro-detail-text">{{ selectedMacro.fullMatch }}</pre>
          </section>
        </div>
      </template>
      <template #footer>
        <el-button @click="macroDetailVisible = false">关闭</el-button>
      </template>
    </BaseDialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, reactive } from "vue";
import InfoCard from "@/components/common/InfoCard.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { Loading, MoreFilled } from "@element-plus/icons-vue";
import { MacroProcessor, MacroRegistry } from "../../macro-engine";
import {
  createMacroContext,
  extractContextFromSession,
} from "../../../../shared/chat/macros/context";
import type { MacroProcessResult } from "../../macro-engine";
import type { ContextPreviewData } from "../../../../shared/chat/context";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { diffLines, diffWordsWithSpace, type Change } from "diff";

const props = defineProps<{
  contextData: ContextPreviewData;
}>();

const macroResult = ref<MacroProcessResult | null>(null);
const macroPreviews = reactive<Record<string, string>>({});
const agentStore = useAgentStore();
const userProfileStore = useUserProfileStore();

// Diff 状态
interface DiffLine {
  type: "add" | "remove" | "context";
  content: string;
  oldLineNo?: number;
  newLineNo?: number;
  parts?: Change[]; // 用于词级差异
}

interface DiffHunk {
  lines: DiffLine[];
  isCollapsed: boolean;
  isChangeHunk: boolean; // 如果此块包含更改则为 True
  hasMacro: boolean; // 如果此块包含宏（即使未更改）则为 True
}

interface MessageDiffResult {
  role: string;
  name?: string;
  original: string;
  modified: string;
  diffHunks: DiffHunk[];
  hasChanges: boolean;
  hasMacros: boolean;
}

const messageResults = ref<MessageDiffResult[]>([]);
const activeMessageNames = ref<number[]>([]);
const allContextExpanded = ref(false);

// 从 contextData 中提取所有原始文本 (仅用于宏统计)
const combinedOriginalText = computed(() => {
  if (!props.contextData) return "";
  const texts: string[] = [];
  props.contextData.presetMessages.forEach((msg: any) => {
    const raw = msg.originalContent || msg.content;
    if (raw) texts.push(raw);
  });
  return texts.join("\n");
});

// 检测原始消息中的宏 (仅用于统计)
const detectedMacros = computed(() => {
  if (!combinedOriginalText.value) return [];
  return MacroProcessor.extractMacros(combinedOriginalText.value);
});

// 去重并统计宏
const uniqueDetectedMacros = computed(() => {
  const macros = detectedMacros.value;
  const map = new Map<
    string,
    { name: string; args: string[]; fullMatch: string; count: number }
  >();

  macros.forEach((m) => {
    if (map.has(m.fullMatch)) {
      map.get(m.fullMatch)!.count++;
    } else {
      map.set(m.fullMatch, {
        name: m.name,
        args: m.args || [],
        fullMatch: m.fullMatch,
        count: 1,
      });
    }
  });

  return Array.from(map.values());
});

type DetectedMacro = (typeof uniqueDetectedMacros.value)[number];

const macroDetailVisible = ref(false);
const selectedMacro = ref<DetectedMacro | null>(null);

function formatMacroPreview(value: string, maxLength = 120): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function showMacroDetail(macro: DetectedMacro) {
  selectedMacro.value = macro;
  macroDetailVisible.value = true;
}

const hasMacros = computed(() => detectedMacros.value.length > 0);

// 检查字符串是否包含宏模式的辅助函数
const containsMacro = (text: string) => /\{\{.*?\}\}/.test(text);

// 计算差异 (纯函数)
const getDiffHunks = (original: string, modified: string): DiffHunk[] => {
  const linesDiff = diffLines(original, modified);
  const hunks: DiffHunk[] = [];
  let currentHunk: DiffLine[] = [];
  let oldLineCount = 1;
  let newLineCount = 1;
  let currentHunkHasChange = false;
  let currentHunkHasMacro = false;

  // 推送当前块的辅助函数
  const pushHunk = () => {
    if (currentHunk.length > 0) {
      const shouldExpand = currentHunkHasChange || currentHunkHasMacro;

      hunks.push({
        lines: [...currentHunk],
        isCollapsed: !shouldExpand,
        isChangeHunk: currentHunkHasChange,
        hasMacro: currentHunkHasMacro,
      });
      currentHunk = [];
      currentHunkHasChange = false;
      currentHunkHasMacro = false;
    }
  };

  const rawOps: { type: "add" | "remove" | "common"; lines: string[] }[] =
    linesDiff
      .map((part) => {
        let lines = part.value.split("\n");
        if (lines.length > 0 && lines[lines.length - 1] === "") {
          lines.pop();
        }
        return {
          type: (part.added ? "add" : part.removed ? "remove" : "common") as
            "add" | "remove" | "common",
          lines: lines,
        };
      })
      .filter((op) => op.lines.length > 0);

  let i = 0;
  while (i < rawOps.length) {
    const op = rawOps[i];

    if (op.type === "common") {
      pushHunk(); // 关闭上一个块

      op.lines.forEach((line) => {
        if (containsMacro(line)) currentHunkHasMacro = true;
        currentHunk.push({
          type: "context",
          content: line,
          oldLineNo: oldLineCount++,
          newLineNo: newLineCount++,
        });
      });
      pushHunk(); // 关闭此上下文块
      i++;
    } else {
      // 检测到更改
      currentHunkHasChange = true;

      // 检查替换块（删除后紧跟添加）
      const nextOp = rawOps[i + 1];

      if (op.type === "remove" && nextOp && nextOp.type === "add") {
        const removeLines = op.lines;
        const addLines = nextOp.lines;
        const maxLen = Math.max(removeLines.length, addLines.length);

        for (let k = 0; k < maxLen; k++) {
          const remLine = removeLines[k];
          const addLine = addLines[k];

          if (remLine !== undefined && addLine !== undefined) {
            // 检查行是否实际上相同（diffLines 可能过于激进或者是空白差异）
            if (remLine === addLine) {
              if (containsMacro(remLine)) currentHunkHasMacro = true;
              currentHunk.push({
                type: "context",
                content: remLine,
                oldLineNo: oldLineCount++,
                newLineNo: newLineCount++,
              });
            } else {
              // 实际差异 -> 词级差异
              if (containsMacro(remLine)) currentHunkHasMacro = true;

              const wordDiff = diffWordsWithSpace(remLine, addLine);

              // 对于旧行：显示公共部分 + 删除部分（过滤掉添加部分）
              currentHunk.push({
                type: "remove",
                content: remLine,
                oldLineNo: oldLineCount++,
                parts: wordDiff.filter((p) => !p.added),
              });

              // 对于新行：显示公共部分 + 添加部分（过滤掉删除部分）
              currentHunk.push({
                type: "add",
                content: addLine,
                newLineNo: newLineCount++,
                parts: wordDiff.filter((p) => !p.removed),
              });
            }
          } else if (remLine !== undefined) {
            if (containsMacro(remLine)) currentHunkHasMacro = true;
            currentHunk.push({
              type: "remove",
              content: remLine,
              oldLineNo: oldLineCount++,
            });
          } else if (addLine !== undefined) {
            currentHunk.push({
              type: "add",
              content: addLine,
              newLineNo: newLineCount++,
            });
          }
        }
        i += 2;
      } else {
        // 单个块（仅添加或删除）
        op.lines.forEach((line) => {
          if (op.type === "remove") {
            if (containsMacro(line)) currentHunkHasMacro = true;
            currentHunk.push({
              type: "remove",
              content: line,
              oldLineNo: oldLineCount++,
            });
          } else {
            currentHunk.push({
              type: "add",
              content: line,
              newLineNo: newLineCount++,
            });
          }
        });
        i++;
      }
    }
  }
  pushHunk(); // 刷新最后一块

  return hunks;
};

const toggleAllContext = () => {
  allContextExpanded.value = !allContextExpanded.value;
  messageResults.value.forEach((msg) => {
    msg.diffHunks.forEach((h) => {
      // 只有原本可以折叠的块（非变更、非宏）才受此开关控制
      if (!h.isChangeHunk && !h.hasMacro) {
        h.isCollapsed = !allContextExpanded.value;
      }
    });
  });
};

const toggleHunk = (msgIndex: number, hunkIndex: number) => {
  const msg = messageResults.value[msgIndex];
  if (msg && msg.diffHunks[hunkIndex]) {
    msg.diffHunks[hunkIndex].isCollapsed =
      !msg.diffHunks[hunkIndex].isCollapsed;

    // 检查是否所有可折叠块的状态都一致，更新全局 allContextExpanded
    updateAllContextState();
  }
};

const updateAllContextState = () => {
  let anyCollapsed = false;
  let hasToggleable = false;

  messageResults.value.forEach((msg) => {
    msg.diffHunks.forEach((h) => {
      if (!h.isChangeHunk && !h.hasMacro) {
        hasToggleable = true;
        if (h.isCollapsed) anyCollapsed = true;
      }
    });
  });

  if (hasToggleable) {
    allContextExpanded.value = !anyCollapsed;
  }
};

watch(
  () => props.contextData,
  async (newData) => {
    macroDetailVisible.value = false;
    selectedMacro.value = null;
    if (!newData || !hasMacros.value) {
      macroResult.value = null;
      messageResults.value = [];
      activeMessageNames.value = [];
      return;
    }

    const agentId = newData.agentInfo.id;
    const agent = agentStore.getAgentById(agentId);

    // 确定生效的用户档案（智能体绑定 > 全局配置）
    const effectiveUserProfile = userProfileStore.getEffectiveProfile(
      agent?.userProfileId
    );

    // 基础上下文，用于宏预览等
    // 注意：如果 contextData 中有 virtualTimeConfig，应该优先使用（这可能是从历史记录恢复的快照）
    // 我们需要构造一个临时的 agent 对象或配置来传递给 createMacroContext
    const effectiveAgent = agent
      ? {
          ...agent,
          // 如果 contextData 中有虚拟时间配置，覆盖 agent 中的配置
          virtualTimeConfig:
            newData.agentInfo.virtualTimeConfig || agent.virtualTimeConfig,
        }
      : newData.agentInfo.virtualTimeConfig
        ? { virtualTimeConfig: newData.agentInfo.virtualTimeConfig }
        : undefined;

    const baseContext = createMacroContext({
      userName: newData.userInfo?.name || "User",
      charName: agent?.name || newData.agentInfo.name || "Assistant",
      agent: effectiveAgent as any, // 使用带有正确时间配置的 agent
      userProfile: effectiveUserProfile || undefined,
      timestamp: newData.targetTimestamp,
      index: newData.sessionIndex,
      detail: newData.sessionDetail,
    });

    if (newData.parameters) {
      Object.entries(newData.parameters).forEach(([key, value]) => {
        if (typeof value === "string" || typeof value === "number") {
          baseContext.variables.set(key, value);
        }
      });
    }

    const processor = new MacroProcessor();
    const results: MessageDiffResult[] = [];
    const activeNames: number[] = [];
    let totalMacroCount = 0;

    try {
      // 只处理预设消息（宏只在预设消息中生效，历史消息不解析宏）
      for (let i = 0; i < newData.presetMessages.length; i++) {
        const msg = newData.presetMessages[i];
        const original = (msg as any).originalContent || msg.content || "";

        // 如果消息为空，跳过
        if (!original.trim()) {
          continue;
        }

        // 为每条消息创建特定的上下文
        const messageContext = createMacroContext({
          userName: msg.userName || baseContext.userName,
          charName: baseContext.charName,
          agent: baseContext.agent,
          userProfile: baseContext.userProfileObj,
          timestamp: msg.timestamp || newData.targetTimestamp,
          index: newData.sessionIndex,
          detail: newData.sessionDetail,
        });

        // 从会话中提取历史上下文（如 lastMessage、lastUserMessage 等）
        // 注意：预设消息的宏应该基于当前会话的最新状态来解析
        if (newData.sessionIndex && newData.sessionDetail) {
          const sessionContext = extractContextFromSession(
            newData.sessionIndex,
            newData.sessionDetail,
            baseContext.agent,
            baseContext.userProfileObj
          );
          Object.assign(messageContext, sessionContext);
        }

        const processResult = await processor.process(
          original,
          messageContext,
          {
            debug: true,
          }
        );

        const modified =
          processResult.phaseOutputs?.afterPostProcess || original;
        const hunks = getDiffHunks(original, modified);
        const hasChanges = original !== modified;
        const hasMacros = containsMacro(original);

        if (hasChanges) {
          activeNames.push(i);
        }

        results.push({
          role: msg.role,
          name: msg.name,
          original,
          modified,
          diffHunks: hunks,
          hasChanges,
          hasMacros,
        });

        // 累加统计信息
        if (processResult) {
          totalMacroCount += processResult.macroCount;
        }
      }

      messageResults.value = results;
      activeMessageNames.value = activeNames;

      // 构造一个伪造的 macroResult 用于顶部统计
      // 注意：这里我们尽可能保持 macroResult 的结构以兼容现有代码
      // 但实际上我们更关心的是 macroCount
      macroResult.value = {
        output: "", // 仅用于占位，不再重要
        hasMacros: totalMacroCount > 0,
        macroCount: totalMacroCount,
        phaseOutputs: {
          original: combinedOriginalText.value,
          afterPreProcess: "",
          afterSubstitute: "",
          afterPostProcess: "",
        },
      };
    } catch (error) {
      console.error("宏处理预览失败:", error);
      macroResult.value = null;
      messageResults.value = [];
    }

    // 预览 (保持不变，基于 detectedMacros)
    Object.keys(macroPreviews).forEach((key) => delete macroPreviews[key]);
    const registry = MacroRegistry.getInstance();
    for (const macro of uniqueDetectedMacros.value) {
      const def = registry.getMacro(macro.name);
      if (def) {
        try {
          // 宏预览也使用基础上下文
          const result = await def.execute(baseContext, macro.args);
          macroPreviews[macro.fullMatch] = result;
        } catch (e) {
          macroPreviews[macro.fullMatch] = "(执行错误)";
        }
      } else {
        macroPreviews[macro.fullMatch] = "(未知宏)";
      }
    }
  },
  { immediate: true }
);
</script>

<style scoped>
.macro-debug-view {
  height: 100%;
  overflow-y: auto;
  padding: 16px;
  box-sizing: border-box;
}

.macro-debug-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.args-list {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.args-list :deep(.el-tag),
.macro-name-tag {
  max-width: 100%;
}

.args-list :deep(.el-tag__content),
.macro-name-tag :deep(.el-tag__content) {
  min-width: 0;
}

.arg-value,
.macro-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.args-more {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.cell-preview,
.preview-value {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: normal;
}

.macro-detail {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.macro-detail-section h4 {
  margin: 0 0 8px;
  color: var(--el-text-color-primary);
  font-size: 14px;
}

.macro-detail-args {
  margin: 0;
  padding-left: 24px;
}

.macro-detail-args li + li {
  margin-top: 8px;
}

.macro-detail-text {
  margin: 0;
  padding: 12px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  font-family: monospace;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.macro-code {
  background-color: var(--el-fill-color-light);
  padding: 2px 4px;
  border-radius: 4px;
  font-family: monospace;
  font-size: 12px;
  color: var(--el-color-primary);
}

.preview-value {
  color: var(--el-color-success);
  font-family: monospace;
  font-weight: 600;
}

.preview-loading {
  color: var(--el-text-color-secondary);
}

.no-args {
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

/* Diff 样式 */
.diff-container {
  font-family: "Consolas", "Monaco", "Courier New", monospace;
  font-size: 13px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  overflow: hidden;
  background: var(--el-bg-color);
}

.diff-hunk {
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.diff-hunk:last-child {
  border-bottom: none;
}

.hunk-divider {
  background-color: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  padding: 4px 16px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  user-select: none;
}
.hunk-divider:hover {
  background-color: var(--el-fill-color);
  color: var(--el-color-primary);
}

.hunk-divider.is-expanded {
  border-bottom: 1px solid var(--el-border-color-lighter);
  opacity: 0.6;
}
.hunk-divider.is-expanded:hover {
  opacity: 1;
}

.diff-line {
  display: flex;
  line-height: 20px;
}

.line-number {
  width: 40px;
  text-align: right;
  padding-right: 8px;
  color: var(--el-text-color-placeholder);
  background-color: var(--el-fill-color-lighter);
  border-right: 1px solid var(--el-border-color-lighter);
  user-select: none;
  flex-shrink: 0;
}

.line-content {
  padding: 0 8px;
  white-space: pre-wrap;
  word-break: break-all;
  flex-grow: 1;
}

/* 颜色 */
.is-added {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 12%,
    transparent
  );
}
.is-added .line-number {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 18%,
    transparent
  );
  color: var(--el-color-success-dark-2);
}

.is-removed {
  background-color: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
}
.is-removed .line-number {
  background-color: color-mix(in srgb, var(--el-color-danger) 18%, transparent);
  color: var(--el-color-danger-dark-2);
}

.is-context {
  color: var(--el-text-color-regular);
}

/* 词级高亮 */
.word-added {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 30%,
    transparent
  );
  border-radius: 2px;
}

.word-removed {
  background-color: color-mix(in srgb, var(--el-color-danger) 30%, transparent);
  text-decoration: line-through;
  border-radius: 2px;
}

.no-changes {
  padding: 20px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.message-diff-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.message-name {
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-right: 4px;
}
</style>
