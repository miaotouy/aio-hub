<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backendToolsClient } from "@/services/backend-tools-client";
import { customMessage } from "@/utils/customMessage";
import { shellKinds, type ShellKind } from "@/shared/runtime/process-settings";
import {
  isProcessRule,
  maxProcessRules,
  type ProcessPermissionMode,
  type ProcessPermissionsSnapshot,
  type ProcessRule,
  type ProcessRuleAction,
} from "@/shared/runtime/process-permissions";

const props = defineProps<{ agentId: string }>();
const open = ref(false);
const busy = ref(false);
const error = ref("");
const saved = ref<ProcessPermissionsSnapshot>();
const mode = ref<ProcessPermissionMode | "legacy">("legacy");
const rules = ref<ProcessRule[]>([]);
const draft = ref<ReturnType<typeof newDraft>>();
const draftError = ref("");
const actionLabels = { allow: "允许", ask: "询问", deny: "拒绝" };
const modeDescription = computed(
  () =>
    ({
      legacy: "恢复智能体原有的审批设置，并清除这里保存的命令规则。",
      confirm: "每条本机命令都由你确认。",
      rules:
        "优先应用拒绝规则；其他规则优先匹配指定目录。同范围的询问优先于允许，未命中时沿用人工或 AI 审批设置。",
      full: "已启用的程序、脚本和会话 Shell 直接运行命令，保留显式拒绝规则。",
    })[mode.value]
);
function newDraft(rule?: ProcessRule, index = -1) {
  return {
    index,
    method: rule?.method ?? ("run" as ProcessRule["method"]),
    action: rule?.action ?? ("ask" as ProcessRuleAction),
    executable: rule?.executable ?? "",
    cwd: rule?.cwd ?? "",
    args: JSON.stringify(rule?.method === "run" ? rule.args : [], null, 2),
    shell: (rule?.method === "shell" ? rule.shell : "pwsh") as ShellKind,
    script: rule?.method === "shell" ? rule.script : "",
  };
}
function applyDraft() {
  if (!draft.value) return;
  const { index, method, action, executable, cwd, args, shell, script } =
    draft.value;
  try {
    const base = { action, executable: executable.trim() };
    const rule =
      method === "run"
        ? {
            ...base,
            method,
            args: JSON.parse(args),
            ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
          }
        : { ...base, method, cwd: cwd.trim(), shell, script };
    if (!isProcessRule(rule))
      throw new Error("请填写绝对程序路径、有效参数和所需的工作目录。");
    if (index < 0) rules.value.push(rule);
    else rules.value[index] = rule;
    draft.value = undefined;
  } catch (cause) {
    draftError.value =
      cause instanceof SyntaxError
        ? '请输入有效的 JSON 字符串数组，例如 ["status", "--short"]。'
        : String((cause as Error).message);
  }
}
function edit(rule?: ProcessRule, index = -1) {
  draftError.value = "";
  draft.value = newDraft(rule, index);
}
async function load() {
  busy.value = true;
  error.value = "";
  draft.value = undefined;
  try {
    const snapshot = await backendToolsClient.getProcessPermissions(
      props.agentId
    );
    mode.value = snapshot.permissions?.mode ?? "legacy";
    rules.value = snapshot.permissions?.rules ?? [];
    saved.value = snapshot;
  } catch (cause) {
    saved.value = undefined;
    error.value = cause instanceof Error ? cause.message : "加载进程权限失败";
  } finally {
    busy.value = false;
  }
}
async function show() {
  open.value = true;
  saved.value = undefined;
  await load();
}
async function save() {
  if (!saved.value || draft.value) return;
  const snapshot = saved.value;
  const selected = mode.value;
  let confirmFullAccess = false;
  if (selected === "full" && snapshot.permissions?.mode !== "full") {
    try {
      await ElMessageBox.confirm(
        `「${snapshot.agentName}」可直接运行已启用的本机进程方法，并使用当前系统账户的文件和网络权限。拒绝规则和工具开关继续生效。`,
        "启用完全访问？",
        {
          type: "warning",
          confirmButtonText: "启用完全访问",
          cancelButtonText: "取消",
          lockScroll: false,
        }
      );
      confirmFullAccess = true;
    } catch {
      return;
    }
  }
  busy.value = true;
  error.value = "";
  try {
    await backendToolsClient.saveProcessPermissions({
      agentId: snapshot.agentId,
      expectedRevision: snapshot.revision,
      permissions:
        selected === "legacy"
          ? null
          : {
              mode: selected,
              rules: rules.value.map((rule) =>
                rule.method === "run"
                  ? { ...rule, args: [...rule.args] }
                  : { ...rule }
              ),
            },
      confirmFullAccess,
    });
    open.value = false;
    customMessage.success("已保存进程权限");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "保存进程权限失败";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <el-button size="small" :disabled="!agentId" @click="show"
    >配置进程权限</el-button
  >
  <BaseDialog
    v-model="open"
    title="进程与脚本 · 审批权限"
    width="640px"
    height="min(700px, 85vh)"
  >
    <template #content>
      <div class="process-permissions" v-loading="busy">
        <el-alert
          v-if="error"
          :title="error"
          type="error"
          :closable="false"
          show-icon
        />
        <el-button v-if="error" size="small" :disabled="busy" @click="load"
          >重新加载</el-button
        >
        <template v-if="saved">
          <el-form label-position="top" :disabled="busy">
            <el-form-item :label="`智能体：${saved.agentName}`">
              <el-select v-model="mode" :disabled="!!draft">
                <el-option label="沿用原审批" value="legacy" />
                <el-option label="逐次确认" value="confirm" />
                <el-option label="按规则审批" value="rules" />
                <el-option label="完全访问" value="full" />
              </el-select>
              <div class="muted">
                拒绝规则始终生效。其余设置在角色选择「规则自动」时生效。
              </div>
              <div class="muted">{{ modeDescription }}</div>
            </el-form-item>
            <template v-if="mode !== 'legacy'">
              <div class="rule-heading">
                <strong>命令规则</strong>
                <el-button
                  size="small"
                  :disabled="!!draft || rules.length >= maxProcessRules"
                  @click="edit()"
                  >添加规则</el-button
                >
              </div>
              <p v-if="!rules.length" class="muted">暂无命令规则。</p>
              <ul v-else class="rule-list">
                <li v-for="(rule, index) in rules" :key="index">
                  <div class="rule-name">
                    <el-tag
                      size="small"
                      :type="
                        rule.action === 'deny'
                          ? 'danger'
                          : rule.action === 'allow'
                            ? 'success'
                            : 'warning'
                      "
                      >{{ actionLabels[rule.action] }}</el-tag
                    >
                    <strong>{{ rule.executable }}</strong>
                  </div>
                  <code>{{
                    rule.method === "shell"
                      ? rule.script
                      : JSON.stringify(rule.args)
                  }}</code>
                  <div class="muted">
                    {{ rule.method === "shell" ? `${rule.shell} · ` : ""
                    }}{{ rule.cwd || "任意工作目录" }}
                  </div>
                  <el-button link :disabled="!!draft" @click="edit(rule, index)"
                    >编辑</el-button
                  >
                  <el-button
                    link
                    type="danger"
                    :disabled="!!draft"
                    @click="rules.splice(index, 1)"
                    >删除</el-button
                  >
                </li>
              </ul>
              <div v-if="draft" class="rule-editor">
                <el-alert
                  v-if="draftError"
                  :title="draftError"
                  type="error"
                  :closable="false"
                />
                <el-form-item label="调用方式">
                  <el-select v-model="draft.method">
                    <el-option label="直接运行程序" value="run" />
                    <el-option label="运行完整 Shell 脚本" value="shell" />
                  </el-select>
                </el-form-item>
                <el-form-item label="审批结果">
                  <el-select v-model="draft.action">
                    <el-option
                      v-for="(label, action) in actionLabels"
                      :key="action"
                      :label="label"
                      :value="action"
                    />
                  </el-select>
                </el-form-item>
                <el-form-item label="程序的实际绝对路径"
                  ><el-input v-model="draft.executable"
                /></el-form-item>
                <el-form-item label="工作目录"
                  ><el-input
                    v-model="draft.cwd"
                    :placeholder="
                      draft.method === 'run'
                        ? '留空匹配任意目录'
                        : '填写实际绝对目录'
                    "
                /></el-form-item>
                <el-form-item
                  v-if="draft.method === 'run'"
                  label="参数数组（按项精确匹配）"
                  ><el-input v-model="draft.args" type="textarea" :rows="3"
                /></el-form-item>
                <template v-else>
                  <el-form-item label="Shell"
                    ><el-select v-model="draft.shell"
                      ><el-option
                        v-for="shell in shellKinds"
                        :key="shell"
                        :label="shell"
                        :value="shell" /></el-select
                  ></el-form-item>
                  <el-form-item label="完整脚本"
                    ><el-input v-model="draft.script" type="textarea" :rows="4"
                  /></el-form-item>
                </template>
                <el-button size="small" @click="draft = undefined"
                  >取消</el-button
                >
                <el-button size="small" type="primary" @click="applyDraft"
                  >应用规则</el-button
                >
              </div>
            </template>
          </el-form>
        </template>
      </div>
    </template>
    <template #footer>
      <el-button :disabled="busy" @click="open = false">关闭</el-button>
      <el-button
        type="primary"
        :disabled="busy || !saved || !!draft"
        @click="save"
        >保存权限</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.process-permissions {
  padding: 12px 16px;
}
.process-permissions :deep(.el-alert) {
  margin-bottom: 8px;
}
.muted {
  color: var(--text-color-secondary);
}
.rule-heading,
.rule-name {
  display: flex;
  gap: 8px;
  align-items: baseline;
}
.rule-heading {
  justify-content: space-between;
}
.rule-name strong {
  min-width: 0;
  overflow-wrap: anywhere;
}
.rule-list {
  padding: 0;
  list-style: none;
}
.rule-list li,
.rule-editor {
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  padding: 10px 12px;
  margin-top: 8px;
}
.rule-list code {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 7em;
  overflow: auto;
}
</style>
