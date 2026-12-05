<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import ToolCallingApprovalPanel from "@/tools/llm-chat/components/message-input/ToolCallingApprovalPanel.vue";
import BranchQueuePanel from "@/tools/llm-chat/components/message-input/BranchQueuePanel.vue";
import GenerationPreparationPanel from "@/tools/llm-chat/components/message-input/GenerationPreparationPanel.vue";
import type { QueuePanelAction } from "@/tools/llm-chat/components/message-input/chatPanelTypes";
import {
  approvalScenarios,
  queueScenarios,
  createApprovalFixture,
  createQueueFixture,
  type ApprovalScenario,
  type QueueScenario,
} from "./chatPanelFixtures";

const approvalScenario = ref<ApprovalScenario>("mixed");
const queueScenario = ref<QueueScenario>("combined");
const previewWidth = ref("960px");
const busy = ref(false);
const freezeCountdown = ref(true);
const fixtureNow = ref(Date.now());
const approval = ref(
  createApprovalFixture(approvalScenario.value, fixtureNow.value)
);
const runs = ref(createQueueFixture(queueScenario.value));
const isSilent = ref(false);
const loadFailed = ref(false);
const lastAction = ref("可直接展开详情、切换发送时机或操作示例。");
const restoredText = ref("");
const approvalKey = ref(0);
const preparationMessage = ref("正在准备消息…");
const preparationMessages = [
  "等待发送…",
  "正在准备消息…",
  "正在检索知识库…",
  "正在处理附件…",
];
const windowRequestCount = computed(() => approval.value.requests.length);
const busyIds = computed(
  () =>
    new Set(busy.value ? approval.value.requests.map((item) => item.id) : [])
);

function resetApproval() {
  fixtureNow.value = Date.now();
  approval.value = createApprovalFixture(
    approvalScenario.value,
    fixtureNow.value
  );
  loadFailed.value = approvalScenario.value === "failed";
  isSilent.value = false;
  approvalKey.value++;
}
function resetQueue() {
  runs.value = createQueueFixture(queueScenario.value);
  restoredText.value = "";
}
function resetAll() {
  resetApproval();
  resetQueue();
  lastAction.value = "示例已重置。";
}
function settle(ids: string[], decision: string) {
  const count = approval.value.requests.filter((item) =>
    ids.includes(item.id)
  ).length;
  approval.value.requests = approval.value.requests.filter(
    (item) => !ids.includes(item.id)
  );
  lastAction.value = `已${decision} ${count} 个示例请求，可点击“重置审批”再次展示。`;
}
function queueAction(id: string, action: QueuePanelAction, inputId?: string) {
  const run = runs.value.find((item) => item.id === id);
  if (!run?.pendingBranch) return;
  if (action === "wait" || action === "interject") {
    run.pendingBranch.interject = action === "interject";
    lastAction.value =
      action === "wait"
        ? "发送时机：本轮结束后。"
        : "发送时机：下个工具后插话。";
  } else if (action === "start") {
    run.awaitingStart = false;
    run.pendingBranch.claimed = true;
    lastAction.value = "示例队列已开始接续。";
  } else {
    const entry = run.pendingBranch.entries.find(
      (item) => item.user.id === inputId
    );
    if (action === "restore") restoredText.value = entry?.preview ?? "";
    run.pendingBranch.entries = run.pendingBranch.entries.filter(
      (item) => item.user.id !== inputId
    );
    if (!run.pendingBranch.entries.length)
      runs.value = runs.value.filter((item) => item.id !== id);
    lastAction.value =
      action === "restore"
        ? "示例消息已撤回，下方可编辑原文。"
        : "已删除示例排队消息。";
  }
}
</script>

<template>
  <div class="chat-panels-tester">
    <header class="preview-toolbar">
      <div>
        <h2>Chat 浮动面板</h2>
        <p>常驻展示聊天中的条件面板，操作仅作用于本页示例。</p>
      </div>
      <div class="preview-controls">
        <label
          >预览宽度
          <el-select v-model="previewWidth" aria-label="预览宽度">
            <el-option value="960px" label="标准 · 960px" />
            <el-option value="520px" label="窄窗 · 520px" />
            <el-option value="100%" label="铺满" />
          </el-select>
        </label>
        <el-checkbox v-model="busy">处理中</el-checkbox>
        <el-button @click="resetAll">重置全部</el-button>
      </div>
    </header>

    <div class="preview-stage" :style="{ maxWidth: previewWidth }">
      <section class="preview-section" aria-label="工具审批预览">
        <div class="section-toolbar">
          <h3>工具审批</h3>
          <label
            >场景
            <el-select
              v-model="approvalScenario"
              aria-label="审批场景"
              @change="resetApproval"
            >
              <el-option
                v-for="(label, value) in approvalScenarios"
                :key="value"
                :value="value"
                :label="label"
              />
            </el-select>
          </label>
          <el-checkbox v-model="freezeCountdown">固定倒计时</el-checkbox>
          <el-button size="small" @click="resetApproval">重置审批</el-button>
        </div>
        <div class="panel-surface approval-surface">
          <ToolCallingApprovalPanel
            :key="approvalKey"
            v-model:is-silent="isSilent"
            :requests="approval.requests"
            :window-request-count="windowRequestCount"
            :presentations="approval.presentations"
            :busy="busyIds"
            :now="freezeCountdown ? fixtureNow : undefined"
            :waiting="true"
            :load-failed="loadFailed"
            @approve="settle([$event], '允许')"
            @reject="settle([$event], '拒绝')"
            @approve-all="
              settle(
                approval.requests.map((item) => item.id),
                '允许'
              )
            "
            @reject-all="
              settle(
                approval.requests.map((item) => item.id),
                '拒绝'
              )
            "
            @refresh="
              loadFailed = false;
              approvalScenario = 'mixed';
              resetApproval();
              lastAction = '已重新加载示例请求。';
            "
          />
          <p
            v-if="!approval.requests.length && !loadFailed"
            class="empty-preview"
          >
            示例请求已处理，点击“重置审批”恢复。
          </p>
        </div>
      </section>

      <section class="preview-section" aria-label="消息排队预览">
        <div class="section-toolbar">
          <h3>消息排队</h3>
          <label
            >场景
            <el-select
              v-model="queueScenario"
              aria-label="排队场景"
              @change="resetQueue"
            >
              <el-option
                v-for="(label, value) in queueScenarios"
                :key="value"
                :value="value"
                :label="label"
              />
            </el-select>
          </label>
          <el-button size="small" @click="resetQueue">重置队列</el-button>
        </div>
        <div class="panel-surface">
          <BranchQueuePanel :runs="runs" :busy="busy" @action="queueAction" />
          <p v-if="!runs.length" class="empty-preview">
            示例队列已清空，点击“重置队列”恢复。
          </p>
          <div class="composer-preview">
            <label for="chat-panel-preview-input">输入区</label>
            <textarea
              id="chat-panel-preview-input"
              v-model="restoredText"
              placeholder="撤回的示例消息会出现在这里"
              rows="2"
            />
          </div>
        </div>
      </section>

      <section class="preview-section" aria-label="发送准备状态预览">
        <div class="section-toolbar">
          <h3>发送准备状态</h3>
          <label
            >状态
            <el-select v-model="preparationMessage" aria-label="准备状态">
              <el-option
                v-for="message in preparationMessages"
                :key="message"
                :value="message"
                :label="message"
              />
            </el-select>
          </label>
        </div>
        <div class="panel-surface preparation-preview">
          <GenerationPreparationPanel
            :pending="[
              { id: 'preview-preparation', message: preparationMessage },
            ]"
          />
        </div>
      </section>
      <p class="action-feedback" role="status" aria-live="polite">
        {{ lastAction }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.chat-panels-tester {
  padding: 20px;
  color: var(--text-color);
}
.preview-toolbar,
.preview-controls,
.section-toolbar,
label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.preview-toolbar {
  justify-content: space-between;
  margin-bottom: 24px;
}
h2,
h3,
p {
  margin: 0;
}
h2 {
  font-size: 20px;
}
h3 {
  font-size: 14px;
  margin-right: auto;
}
.preview-toolbar p {
  margin-top: 8px;
}
p,
label {
  font-size: 13px;
  color: var(--text-color-secondary);
}
textarea {
  font: inherit;
  color: var(--text-color);
  background: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  padding: 6px 8px;
}
textarea:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
.el-select {
  width: 180px;
  max-width: 100%;
}
.preview-stage {
  width: 100%;
  margin: 0 auto;
}
.preview-section {
  margin-bottom: 24px;
  min-width: 0;
}
.section-toolbar {
  margin-bottom: 10px;
}
.panel-surface {
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 12px;
  overflow: hidden;
}
.approval-surface {
  padding: 16px 8px 4px;
}
.empty-preview {
  padding: 16px;
}
.composer-preview {
  padding: 12px;
}
.preparation-preview {
  padding: 8px 12px;
}
.composer-preview label {
  display: block;
  margin-bottom: 8px;
}
textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  min-height: 64px;
}
.action-feedback {
  padding-bottom: 16px;
}
</style>
