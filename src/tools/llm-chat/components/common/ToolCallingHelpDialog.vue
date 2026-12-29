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
import BaseDialog from "@/components/common/BaseDialog.vue";
import { Cpu, Power, Zap, Info } from "lucide-vue-next";

const props = defineProps<{
  modelValue: boolean;
}>();

const toolsMacro = "{{tools}}";
const toolsMacroWithArgs = "{{tools::toolId1::toolId2}}";
const toolPromptMacro = "{{tool_prompt}}";
const toolUsageMacro = "{{tool_usage}}";
const toolContextMacro = "{{tool_context}}";
const toolContextMacroWithArgs = "{{tool_context::toolId1}}";

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
}>();

const handleClose = () => {
  emit("update:modelValue", false);
};
</script>

<template>
  <BaseDialog
    :model-value="props.modelValue"
    title="工具调用帮助"
    width="720px"
    @close="handleClose"
  >
    <template #content>
      <div class="help-content">
        <div class="help-section">
          <div class="section-title">
            <Info :size="16" class="title-icon info-icon" />
            <span>从聊天配置当前角色</span>
          </div>
          <p class="section-desc">
            点输入区的扳手，在面板标题栏开关工具调用、选择审批模式或切换「JS
            编排」。这些设置直接保存到当前角色。点工具行的齿轮可就地修改设置。右上角的齿轮直达「工具与方法」，进入后可切换页面：
          </p>
          <div class="macro-info">
            <div class="macro-item">
              <strong>工具与方法</strong>
              <span>选择可用的工具和方法，设置放行、权限与说明。</span>
            </div>
            <div class="macro-item">
              <strong>投递与编排</strong>
              <span>
                选择投递方式，配置原生函数的 JS 工具编排、合并搜索，或 VCP
                文本的角色转换。 使用原生投递且已加载支持编排的 AIO
                方法时，模型可用 JavaScript 串联操作。
              </span>
            </div>
            <div class="macro-item">
              <strong>审批与限制</strong>
              <span>
                配置角色的 AI
                审批、最大迭代、默认超时和请求间隔。「审批模型（全局）」单独保存各角色共用的模型配置。
              </span>
            </div>
          </div>
        </div>
        <div class="help-section">
          <div class="section-title">
            <Cpu :size="16" class="title-icon" />
            <span>方法开关与放行</span>
          </div>
          <div class="dimension-cards">
            <div class="dimension-card">
              <div class="card-header">
                <Power :size="14" class="power-icon" />
                <span>启用状态（电源）</span>
              </div>
              <div class="card-body">
                <p>控制角色可用的工具和方法。</p>
                <ul>
                  <li>
                    <strong>工具级：</strong>
                    关闭工具后，该工具的所有方法停用。
                  </li>
                  <li>
                    <strong>方法级：</strong>
                    可单独关闭某个方法。
                  </li>
                </ul>
              </div>
            </div>

            <div class="dimension-card">
              <div class="card-header">
                <Zap :size="14" class="zap-icon" />
                <span>放行（闪电）</span>
              </div>
              <div class="card-body">
                <p>在规则自动模式下放行工具或方法的通用审批。</p>
                <ul>
                  <li>
                    <strong>手动模式：</strong>
                    手动模式逐次确认，已配置的闪电和 AI 审批会保留。
                  </li>
                  <li>
                    <strong>工具级：</strong>
                    为整个工具设置放行。
                  </li>
                  <li>
                    <strong>方法级：</strong>
                    可单独为某个方法设置放行。
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        <div class="help-section">
          <div class="section-title">
            <Zap :size="16" class="title-icon zap-icon" />
            <span>当前角色的审批模式</span>
          </div>
          <div class="relation-flow">
            <div class="flow-step">
              <div class="step-badge">1</div>
              <div class="step-text">
                <strong>手动</strong>
                <span> 已授权调用由你确认。三档均保留禁止规则。 </span>
              </div>
            </div>
            <div class="flow-arrow">→</div>
            <div class="flow-step">
              <div class="step-badge">2</div>
              <div class="step-text">
                <strong>规则自动</strong>
                <span>
                  工具或方法任一级闪电点亮即可放行通用审批。进程、文件权限和技能仍按专属设置检查。待审批调用根据角色设置交给
                  AI 或由你确认。
                </span>
              </div>
            </div>
            <div class="flow-arrow">→</div>
            <div class="flow-step">
              <div class="step-badge">3</div>
              <div class="step-text">
                <strong>不审批</strong>
                <span> 已授权调用跳过人工与 AI 确认，包括进程逐次确认。 </span>
              </div>
            </div>
          </div>
        </div>

        <div class="help-section">
          <div class="section-title">
            <Info :size="16" class="title-icon info-icon" />
            <span>提示词宏与注入说明</span>
          </div>
          <div class="macro-info">
            <div class="macro-item">
              <code>{{ toolPromptMacro }}</code>
              <span>在预设的指定位置插入 VCP 文本工具说明。</span>
            </div>
            <div class="macro-item">
              <code>{{ toolsMacro }}</code>
              <span>
                注入当前启用的工具和方法定义，让模型知道自己有哪些工具可用。
                支持通过参数指定工具 ID 列表（如
                <code>{{ toolsMacroWithArgs }}</code>
                ）。
              </span>
            </div>
            <div class="macro-item">
              <code>{{ toolUsageMacro }}</code>
              <span>
                注入工具调用的当前协议模板格式（如vcp）的说明，指导模型如何正确输出工具调用格式。
              </span>
            </div>
            <div class="macro-item">
              <code>{{ toolContextMacro }}</code>
              <span>
                注入当前已启用工具的实时运行时上下文数据，支持通过参数指定工具
                ID 列表 （如<code>{{ toolContextMacroWithArgs }}</code
                >）。
              </span>
            </div>
            <div class="macro-item">
              <strong>自动补齐工具说明</strong>
              <span>
                开启 AIO
                工具调用后，文本投递会在对话历史前补齐工具说明。预设中的工具说明锚点、工具宏和手写调用示例优先。
              </span>
            </div>
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <el-button type="primary" size="small" @click="handleClose">
        我知道了
      </el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.help-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 4px;
}

.help-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.title-icon {
  color: var(--el-color-primary);
}

.zap-icon {
  color: var(--el-color-warning) !important;
}

.power-icon {
  color: var(--el-color-success) !important;
}

.info-icon {
  color: var(--el-color-info) !important;
}

.section-desc {
  font-size: 12px;
  color: var(--el-text-color-regular);
  margin: 0;
  line-height: 1.5;
}

.dimension-cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 4px;
}

.dimension-card {
  background: var(--el-fill-color-blank);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.card-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.card-body {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  line-height: 1.5;
}

.card-body p {
  margin: 0 0 6px 0;
}

.card-body ul {
  margin: 0;
  padding-left: 16px;
}

.card-body li {
  margin-bottom: 4px;
}

.relation-flow {
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.flow-step {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.step-badge {
  background: color-mix(in srgb, var(--el-color-primary) 18%, transparent);
  color: var(--el-color-primary);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: bold;
  flex-shrink: 0;
  margin-top: 2px;
}

.step-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.step-text strong {
  color: var(--el-text-color-primary);
}

.step-text span {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  line-height: 1.4;
}

.flow-arrow {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  padding-left: 5px;
  margin: -2px 0;
}

.macro-info {
  background: var(--el-fill-color-blank);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.macro-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.macro-item code {
  align-self: flex-start;
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
  padding: 2px 6px;
  border-radius: 4px;
  font-family: var(--el-font-family-mono);
  font-weight: bold;
}
</style>
