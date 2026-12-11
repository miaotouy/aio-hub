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
  <aside class="config-sidebar">
    <InfoCard title="渲染配置" class="config-card">
      <!-- 渲染器版本选择 -->
      <div class="control-section">
        <label class="control-label">渲染器版本</label>
        <el-select v-model="rendererVersion" style="width: 100%">
          <el-option
            v-for="versionMeta in enabledVersions"
            :key="versionMeta.version"
            :label="versionMeta.name"
            :value="versionMeta.version"
            :title="versionMeta.description"
          >
            <div class="version-option">
              <span>{{ versionMeta.name }}</span>
              <el-tag
                v-for="tag in versionMeta.tags"
                :key="tag"
                size="small"
                :type="
                  tag === '基础'
                    ? 'success'
                    : tag === '高级'
                      ? 'warning'
                      : 'info'
                "
                style="margin-left: 4px"
              >
                {{ tag }}
              </el-tag>
            </div>
          </el-option>
        </el-select>
      </div>

      <!-- 测试角色选择 -->
      <div class="control-section">
        <label class="control-label">测试角色 (用于资产解析)</label>
        <div class="profile-selector">
          <el-radio-group
            v-model="profileType"
            size="small"
            class="profile-type-radio"
          >
            <el-radio-button value="agent">智能体</el-radio-button>
            <el-radio-button value="user">用户</el-radio-button>
          </el-radio-group>

          <el-select
            v-if="profileType === 'agent'"
            v-model="selectedProfileId"
            placeholder="选择智能体档案"
            clearable
            style="width: 100%"
          >
            <el-option
              v-for="agent in agents"
              :key="agent.id"
              :label="agent.displayName || agent.name"
              :value="agent.id"
            >
              <div class="agent-option">
                <Avatar
                  :src="resolveAgentAvatarPath(agent) || ''"
                  :alt="agent.displayName || agent.name"
                  :size="24"
                />
                <span>{{ agent.displayName || agent.name }}</span>
              </div>
            </el-option>
          </el-select>

          <el-select
            v-else
            v-model="selectedProfileId"
            placeholder="选择用户档案"
            clearable
            style="width: 100%"
          >
            <el-option
              v-for="profile in userProfiles"
              :key="profile.id"
              :label="profile.displayName || profile.name"
              :value="profile.id"
            >
              <div class="agent-option">
                <Avatar
                  :src="resolveProfileAvatarPath(profile) || ''"
                  :alt="profile.displayName || profile.name"
                  :size="24"
                />
                <span>{{ profile.displayName || profile.name }}</span>
              </div>
            </el-option>
          </el-select>
        </div>
      </div>

      <!-- 预设内容选择 -->
      <div class="control-section">
        <label class="control-label">预设内容</label>
        <el-select
          v-model="selectedPreset"
          placeholder="选择预设内容"
          clearable
          @change="loadPreset"
          style="width: 100%"
        >
          <el-option
            v-for="preset in presets"
            :key="preset.id"
            :label="preset.name"
            :value="preset.id"
          />
        </el-select>
      </div>

      <!-- 代码块调试 -->
      <div class="control-section">
        <!-- 调试：强制预览模式 -->
        <div class="control-item">
          <div class="control-header">
            <el-tooltip
              content="开启后将强制保持在 PreCodeNode 预览状态，不初始化正式编辑器，方便调试样式"
              placement="right"
              :show-after="300"
            >
              <label style="color: var(--el-color-warning)"
                >调试：锁定预览模式</label
              >
            </el-tooltip>
            <el-switch v-model="debugPreFallback" size="small" />
          </div>
        </div>
      </div>

      <!-- HTML 渲染控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">HTML 预览</label>
          <el-tooltip
            content="开启后，HTML 代码块将默认以预览模式显示"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="defaultRenderHtml" />
          </el-tooltip>
        </div>
      </div>

      <!-- 代码块默认展开控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">代码块默认展开</label>
          <el-tooltip
            content="开启后，消息中的代码块将默认处于展开状态"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="defaultCodeBlockExpanded" />
          </el-tooltip>
        </div>
      </div>

      <!-- 工具调用默认折叠控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">工具调用默认折叠</label>
          <el-tooltip
            content="开启后，消息中的工具调用将默认处于折叠状态"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="defaultToolCallCollapsed" />
          </el-tooltip>
        </div>
      </div>

      <!-- VCP 围栏模糊模式 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">VCP 围栏模糊模式</label>
          <el-tooltip
            content="仅在渲染侧恢复唯一且结构可验证的 ESCAPE 错误闭合，并显示警告；不会执行错误工具调用"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="vcpFuzzyModeEnabled" />
          </el-tooltip>
        </div>
      </div>

      <!-- CDN 本地化控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">CDN 本地化</label>
          <el-tooltip
            content="开启后，HTML 预览将自动拦截 CDN 资源并重定向到本地库"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="enableCdnLocalizer" />
          </el-tooltip>
        </div>
      </div>

      <!-- 无边框模式控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">无边框模式</label>
          <el-tooltip
            content="开启后，HTML 渲染将移除外框和头部，直接嵌入消息流中"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="seamlessMode" />
          </el-tooltip>
        </div>
      </div>

      <!-- 危险 HTML 控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label" style="color: var(--el-color-danger)"
            >允许危险 HTML</label
          >
          <el-tooltip
            content="允许渲染黑名单中的标签（如 script, iframe 等），开启后可能存在安全风险"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="allowDangerousHtml" />
          </el-tooltip>
        </div>
      </div>

      <!-- 进入动画控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">节点进入动画</label>
          <el-tooltip
            content="开启后，渲染的节点将有淡入效果"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="enableEnterAnimation" />
          </el-tooltip>
        </div>

        <div v-if="enableEnterAnimation" class="control-item">
          <label>流式文字特效</label>
          <el-select v-model="streamEffect" style="width: 100%">
            <el-option
              v-for="option in STREAM_EFFECT_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <p class="stream-effect-hint">
            {{
              STREAM_EFFECT_OPTIONS.find(
                (option) => option.value === streamEffect
              )?.description
            }}
          </p>
        </div>

        <!-- 安全护栏控制 -->
        <div class="control-section">
          <div class="control-header">
            <label class="control-label">渲染安全护栏</label>
            <el-tooltip
              content="开启后将启用多项性能和安全限制（如节点数上限、超时检测等），关闭后将放开限制以支持超长内容渲染"
              placement="left"
              :show-after="300"
            >
              <el-switch v-model="safetyGuardEnabled" />
            </el-tooltip>
          </div>
        </div>
      </div>

      <!-- 流式输出控制 -->
      <div class="control-section">
        <div class="control-header">
          <label class="control-label">流式输出</label>
          <el-tooltip
            content="开启后将模拟流式输出效果，逐字符渲染内容"
            placement="left"
            :show-after="300"
          >
            <el-switch v-model="streamEnabled" />
          </el-tooltip>
        </div>

        <template v-if="streamEnabled">
          <div class="control-item">
            <div class="control-header">
              <el-tooltip
                content="开启后，输入框将实时显示流式生成的内容（打字机效果）"
                placement="right"
                :show-after="300"
              >
                <label>同步输入进度</label>
              </el-tooltip>
              <el-switch v-model="syncInputProgress" size="small" />
            </div>
          </div>

          <!-- 平滑化控制 -->
          <div class="control-item">
            <div class="control-header">
              <el-tooltip
                content="开启后，将通过 StreamController 进行语义分块平滑输出"
                placement="right"
                :show-after="300"
              >
                <label>流式平滑化</label>
              </el-tooltip>
              <el-switch v-model="smoothingEnabled" size="small" />
            </div>
          </div>

          <!-- AST 节流开关 -->
          <div class="control-item">
            <div class="control-header">
              <el-tooltip
                content="开启后，AST 更新将按设定频率节流；关闭后，将随 rAF 即时更新"
                placement="right"
                :show-after="300"
              >
                <label>启用更新节流</label>
              </el-tooltip>
              <el-switch v-model="throttleEnabled" size="small" />
            </div>
          </div>

          <!-- 高级日志开关 -->
          <div class="control-item">
            <div class="control-header">
              <el-tooltip
                content="开启后将打印每帧 emit、每个 chunk 等高频调试日志（⚠️ 会刷屏，仅排查问题时使用）"
                placement="right"
                :show-after="300"
              >
                <label style="color: var(--el-color-warning)">高级日志</label>
              </el-tooltip>
              <el-switch v-model="verboseLogging" size="small" />
            </div>
          </div>

          <!-- 分词器选择 -->
          <div class="control-item">
            <el-tooltip
              content="选择用于分词的模型，影响 token 分隔的准确性"
              placement="right"
              :show-after="300"
            >
              <label>分词器</label>
            </el-tooltip>
            <el-select
              v-model="selectedTokenizer"
              size="small"
              style="width: 100%"
            >
              <el-option
                v-for="tokenizer in availableTokenizers"
                :key="tokenizer.name"
                :label="tokenizer.description"
                :value="tokenizer.name"
              />
            </el-select>
          </div>

          <div class="control-item">
            <div class="item-header">
              <el-tooltip
                content="控制流式输出的速度，数值越大输出越快"
                placement="right"
                :show-after="300"
              >
                <label>输出速度</label>
              </el-tooltip>
              <span class="unit">token/秒</span>
            </div>
            <div class="slider-wrapper">
              <el-slider
                v-model="streamSpeed"
                :min="1"
                :max="500"
                :step="5"
                show-input
                :input-size="'small'"
              />
            </div>
          </div>

          <div class="control-item">
            <div class="item-header">
              <el-tooltip
                content="开始渲染前的等待时间，用于模拟真实场景"
                placement="right"
                :show-after="300"
              >
                <label>初始延迟</label>
              </el-tooltip>
              <span class="unit">毫秒</span>
            </div>
            <div class="slider-wrapper">
              <el-slider
                v-model="initialDelay"
                :min="0"
                :max="2000"
                :step="100"
                show-input
                :input-size="'small'"
              />
            </div>
          </div>

          <div class="control-item">
            <div class="item-header">
              <el-tooltip
                content="控制 AST 更新的节流时间，数值越小越实时，但性能开销越大"
                placement="right"
                :show-after="300"
              >
                <label>AST 节流</label>
              </el-tooltip>
              <span class="unit">毫秒</span>
            </div>
            <div class="slider-wrapper">
              <el-slider
                v-model="throttleMs"
                :min="16"
                :max="512"
                :step="8"
                show-input
                :input-size="'small'"
              />
            </div>
          </div>

          <!-- 波动模式控制 -->
          <div class="control-item" style="margin-top: 20px">
            <div class="control-header">
              <el-tooltip
                content="开启后将随机波动延迟和字符数量，模拟真实流式输出"
                placement="right"
                :show-after="300"
              >
                <label>波动模式</label>
              </el-tooltip>
              <el-switch v-model="fluctuationEnabled" />
            </div>
          </div>

          <template v-if="fluctuationEnabled">
            <div class="control-item">
              <div class="item-header">
                <el-tooltip
                  content="每次输出的延迟时间范围"
                  placement="right"
                  :show-after="300"
                >
                  <label>延迟波动范围</label>
                </el-tooltip>
                <span class="unit">毫秒</span>
              </div>
              <div class="range-inputs">
                <el-input-number
                  v-model="delayFluctuation.min"
                  :min="10"
                  :max="delayFluctuation.max - 10"
                  :step="10"
                  size="small"
                  controls-position="right"
                />
                <span class="range-separator">~</span>
                <el-input-number
                  v-model="delayFluctuation.max"
                  :min="delayFluctuation.min + 10"
                  :max="1000"
                  :step="10"
                  size="small"
                  controls-position="right"
                />
              </div>
            </div>

            <div class="control-item">
              <div class="item-header">
                <el-tooltip
                  content="每次输出的 token 数量范围"
                  placement="right"
                  :show-after="300"
                >
                  <label>Token 数波动范围</label>
                </el-tooltip>
                <span class="unit">token</span>
              </div>
              <div class="range-inputs">
                <el-input-number
                  v-model="charsFluctuation.min"
                  :min="1"
                  :max="charsFluctuation.max - 1"
                  :step="1"
                  size="small"
                  controls-position="right"
                />
                <span class="range-separator">~</span>
                <el-input-number
                  v-model="charsFluctuation.max"
                  :min="charsFluctuation.min + 1"
                  :max="50"
                  :step="1"
                  size="small"
                  controls-position="right"
                />
              </div>
            </div>
          </template>
        </template>
      </div>

      <!-- 元数据模拟 -->
      <div class="control-section">
        <div class="control-header">
          <el-tooltip
            content="模拟生成元数据（如开始时间等），用于测试计时功能"
            placement="right"
            :show-after="300"
          >
            <label class="control-label">元数据模拟</label>
          </el-tooltip>
          <el-switch v-model="simulateMeta" />
        </div>

        <template v-if="simulateMeta">
          <div class="control-item">
            <label>模拟项</label>
            <div style="font-size: 12px; color: var(--text-color-secondary)">
              将在流式开始时自动注入 requestStartTime，结束时注入
              requestEndTime。
            </div>
          </div>
        </template>
      </div>

      <!-- LLM 思考块规则配置 -->
      <div class="control-section">
        <LlmThinkRulesEditor v-model="llmThinkRules" />
      </div>
    </InfoCard>
  </aside>
</template>

<script setup lang="ts">
import { STREAM_EFFECT_OPTIONS } from "../../../../shared/rich-text/stream-effects";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import {
  useRichTextRendererStore,
  availableVersions,
} from "../../stores/store";
import { presets } from "../../config/presets";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { resolveProfileAvatarPath } from "@/tools/user-profile-manager/utils/profileAssetUtils";
import type { ChatAgent } from "@/shared/agents/types";
import type { UserProfile } from "@/shared/user-profiles/types";
import { tokenCalculatorRegistry } from "@/tools/token-calculator/token-calculator.registry";
import Avatar from "@/components/common/Avatar.vue";
import InfoCard from "@/components/common/InfoCard.vue";
import LlmThinkRulesEditor from "../../components/LlmThinkRulesEditor.vue";

defineProps<{
  agents: ChatAgent[];
  userProfiles: UserProfile[];
}>();

// Props for local state
const selectedTokenizer = defineModel<string>("selectedTokenizer", {
  required: true,
});
const simulateMeta = defineModel<boolean>("simulateMeta", { required: true });

// Store
const store = useRichTextRendererStore();
const {
  selectedPreset,
  inputContent,
  smoothingEnabled,
  throttleEnabled,
  verboseLogging,
  streamEnabled,
  syncInputProgress,
  streamSpeed,
  initialDelay,
  throttleMs,
  fluctuationEnabled,
  delayFluctuation,
  charsFluctuation,
  rendererVersion,
  defaultRenderHtml,
  defaultCodeBlockExpanded,
  defaultToolCallCollapsed,
  allowDangerousHtml,
  enableCdnLocalizer,
  enableEnterAnimation,
  streamEffect,
  safetyGuardEnabled,
  vcpFuzzyModeEnabled,
  llmThinkRules,
  seamlessMode,
  profileType,
  selectedProfileId,
  debugPreFallback,
} = storeToRefs(store);

// Computed
const enabledVersions = computed(() =>
  availableVersions.filter((v: any) => v.enabled)
);
const availableTokenizers = tokenCalculatorRegistry.getAvailableTokenizers();

// Methods
const loadPreset = () => {
  const preset = presets.find((p: any) => p.id === selectedPreset.value);
  if (preset) {
    inputContent.value = preset.content;
  }
};
</script>

<style scoped>
.stream-effect-hint {
  margin: 6px 0 0;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.config-sidebar {
  width: 360px;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  height: 100%;
  overflow: hidden;
}

.config-card.info-card {
  height: 100%;
  display: flex;
  flex-direction: column;
  border: none;
  border-radius: 0;
  background-color: transparent;
  backdrop-filter: none;
}

.config-card :deep(.el-card__body) {
  flex: 1;
  min-height: 0;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  overflow-y: auto;
}

.control-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}

.control-label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 4px;
}

.control-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.control-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.control-item label {
  font-size: 13px;
  color: var(--text-color-secondary);
  font-weight: 500;
}

.item-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.slider-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
}

.slider-wrapper :deep(.el-slider) {
  flex: 1;
}

/* 缩窄滑块自带的输入框 */
.slider-wrapper :deep(.el-input-number--small) {
  width: 100px;
}

.unit {
  font-size: 12px;
  color: var(--text-color-light);
  white-space: nowrap;
}

.range-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
}

.range-inputs :deep(.el-input-number) {
  width: 100px;
}

.range-separator {
  font-size: 14px;
  color: var(--text-color-secondary);
  font-weight: 500;
}

.version-option {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
}

.version-option span:first-child {
  flex: 1;
}

.profile-selector {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  background-color: var(--input-bg);
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
}

.profile-type-radio {
  display: flex;
  width: 100%;
}

.profile-type-radio :deep(.el-radio-button) {
  flex: 1;
}

.profile-type-radio :deep(.el-radio-button__inner) {
  width: 100%;
}

.agent-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}

.user-profile-mock {
  margin-top: 4px;
}

.user-profile-mock :deep(.el-alert) {
  padding: 8px 12px;
}
.config-card :deep(.el-card__header) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  flex-shrink: 0;
}
</style>
