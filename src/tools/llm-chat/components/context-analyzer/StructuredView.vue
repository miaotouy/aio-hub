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
  <div ref="reader" class="structured-view" @scroll.passive="followReader">
    <header class="context-header">
      <div class="participant">
        <Avatar
          :src="resolveAgentAvatarPath(contextData.agentInfo) || ''"
          :alt="agentDisplayName"
          :size="48"
          shape="square"
          :radius="6"
        />
        <div>
          <small>智能体</small
          ><strong :title="agentDisplayName">{{ agentDisplayName }}</strong>
          <span
            v-if="
              contextData.agentInfo.name &&
              contextData.agentInfo.name !== agentDisplayName
            "
            :title="contextData.agentInfo.name"
            >{{ contextData.agentInfo.name }}</span
          >
        </div>
      </div>
      <div class="participant">
        <Avatar
          :src="userAvatar"
          :alt="userDisplayName || '用户'"
          :size="48"
          shape="square"
          :radius="6"
        />
        <div>
          <small
            >用户档案<template v-if="userInfo?.id">
              ·
              {{
                userInfo.id === contextData.agentInfo.userProfileId
                  ? "智能体绑定"
                  : "全局选择"
              }}</template
            ></small
          >
          <strong :title="userDisplayName">{{
            userDisplayName || "未设置"
          }}</strong>
          <span
            v-if="userInfo?.name && userInfo.name !== userDisplayName"
            :title="userInfo.name"
            >{{ userInfo.name }}</span
          >
        </div>
      </div>
      <div class="model-info">
        <small>模型</small
        ><span :title="modelDisplayName"
          ><DynamicIcon
            v-if="modelIcon"
            :src="modelIcon"
            :size="16"
            alt=""
          /><b>{{ modelDisplayName }}</b></span
        >
        <small>配置文件</small
        ><span :title="profileName"
          ><DynamicIcon
            v-if="providerIcon"
            :src="providerIcon"
            :size="16"
            alt=""
          /><b>{{ profileName }}</b></span
        >
      </div>
    </header>
    <ContextUsageOverview
      :context-data="contextData"
      @show-analysis="emit('showAnalysis')"
    />
    <div v-if="stats.truncatedMessageCount" class="truncation">
      已截断 {{ stats.truncatedMessageCount }} 条历史消息<template
        v-if="stats.savedTokenCount != null"
        >，节省 {{ stats.savedTokenCount.toLocaleString() }} tokens</template
      >
    </div>

    <InfoCard v-if="compositionSources.length">
      <template #header>合并消息来源</template>
      <div
        v-for="message in compositionSources"
        :key="message.id"
        class="composition-source-row"
      >
        <span>{{ message.name || "合并消息" }}</span
        ><el-button link type="primary" @click="editingSourceId = message.id"
          >编辑来源</el-button
        >
      </div>
    </InfoCard>
    <PresetCompositionSourceEditor
      v-if="editingSourceId"
      :visible="true"
      :agent-id="contextData.agentInfo.id!"
      :message-id="editingSourceId"
      @update:visible="editingSourceId = null"
    />
    <InfoCard
      v-if="contextData.nativeToolDeclarations?.length"
      class="native-tools-card"
    >
      <NativeToolDeclarations
        :declarations="contextData.nativeToolDeclarations"
        :token-count="contextData.statistics.nativeToolTokenCount"
        :details="contextData.nativeToolDetails"
        :default-expanded="
          !!(
            contextData.toolDelivery?.conflict ||
            contextData.toolDelivery?.warning
          )
        "
        title="原生工具声明"
      >
        <template #intro>
          <ToolDeliverySummary
            v-if="
              contextData.toolDelivery ||
              contextData.presetConditionSkips?.length
            "
            class="tool-delivery-overview"
            :delivery="contextData.toolDelivery"
            :preset-condition-skips="contextData.presetConditionSkips"
            :preset-tool-warnings="contextData.presetToolWarnings"
            hide-native-method-count
          />
        </template>
        <template #footer>
          <p class="tool-token-note">
            工具声明已计入总 Token。逐项 Token
            按本地分词结果分摊整体估算，字符数包含声明封装；服务端用量以实际返回为准。
          </p>
        </template>
      </NativeToolDeclarations>
    </InfoCard>
    <InfoCard
      v-else-if="
        contextData.toolDelivery || contextData.presetConditionSkips?.length
      "
      class="delivery-card"
    >
      <ToolDeliverySummary
        class="tool-delivery-overview"
        :delivery="contextData.toolDelivery"
        :preset-condition-skips="contextData.presetConditionSkips"
        :preset-tool-warnings="contextData.presetToolWarnings"
      />
    </InfoCard>
    <!-- 世界书条目 -->
    <InfoCard
      v-if="
        contextData.worldbookEntries && contextData.worldbookEntries.length > 0
      "
      class="worldbook-section-card"
    >
      <template #header>
        <div
          class="card-header clickable"
          @click="worldbookExpanded = !worldbookExpanded"
        >
          <div class="header-left">
            <ChevronRight
              class="expand-icon"
              :class="{ expanded: worldbookExpanded }"
              :size="16"
            />
            <WandSparkles class="worldbook-color" :size="17" />
            <span>激活的世界书条目</span>
          </div>
          <div class="header-tags">
            <el-tag size="small" type="warning">
              {{ contextData.worldbookEntries.length }} 条
            </el-tag>
            <el-tag
              v-if="contextData.statistics.worldbookTokenCount"
              size="small"
              type="success"
            >
              {{ contextData.statistics.worldbookTokenCount.toLocaleString() }}
              tokens
            </el-tag>
            <el-tag
              v-if="contextData.statistics.worldbookCharCount"
              size="small"
              type="info"
            >
              {{ contextData.statistics.worldbookCharCount.toLocaleString() }}
              字符
            </el-tag>
            <el-divider direction="vertical" />
            <el-button
              link
              type="primary"
              size="small"
              class="expand-all-btn"
              @click.stop="toggleAllEntries"
            >
              {{ isAllEntriesExpanded ? "一键收起" : "一键展开" }}
            </el-button>
          </div>
        </div>
      </template>
      <el-collapse-transition>
        <div v-if="worldbookExpanded" class="worldbook-list">
          <div
            v-for="entry in contextData.worldbookEntries"
            :key="entry.uid"
            class="worldbook-entry"
          >
            <div class="entry-header" @click="toggleEntryExpand(entry.uid)">
              <div class="entry-title">
                <el-icon
                  class="expand-icon small"
                  :class="{ expanded: expandedEntries.has(entry.uid) }"
                >
                  <ArrowRight />
                </el-icon>
                <span class="entry-name">
                  {{ entry.comment || `条目 #${entry.uid}` }}
                </span>
                <el-tag
                  v-if="entry.constant"
                  size="small"
                  type="danger"
                  effect="dark"
                >
                  常量
                </el-tag>
                <el-tag
                  size="small"
                  type="info"
                  effect="plain"
                  class="entry-source-tag"
                >
                  {{ entry.worldbookName }}
                </el-tag>
              </div>
              <div class="entry-meta">
                <el-tag size="small" type="warning" effect="plain">
                  {{ getPositionLabel(entry.position, entry.depth) }}
                </el-tag>
                <el-tag
                  v-if="entry.tokenCount !== undefined"
                  size="small"
                  type="success"
                >
                  {{ entry.tokenCount }} tokens
                </el-tag>
                <el-tag size="small" type="info">
                  {{ entry.charCount }} 字符
                </el-tag>
              </div>
            </div>
            <el-collapse-transition>
              <div v-if="expandedEntries.has(entry.uid)" class="entry-details">
                <!-- 关键词信息 -->
                <div class="worldbook-keywords">
                  <div v-if="entry.keys.length > 0" class="keyword-group">
                    <el-icon class="keyword-icon"><Key /></el-icon>
                    <span class="keyword-label">主要:</span>
                    <el-tag
                      v-for="(key, idx) in entry.keys.slice(0, 8)"
                      :key="idx"
                      size="small"
                      type="primary"
                      effect="plain"
                      class="keyword-tag"
                    >
                      {{ key }}
                    </el-tag>
                    <span v-if="entry.keys.length > 8" class="more-keywords">
                      +{{ entry.keys.length - 8 }}
                    </span>
                  </div>
                  <div
                    v-if="entry.keysecondary.length > 0"
                    class="keyword-group"
                  >
                    <span class="keyword-label">次要:</span>
                    <el-tag
                      v-for="(key, idx) in entry.keysecondary.slice(0, 5)"
                      :key="idx"
                      size="small"
                      type="info"
                      effect="plain"
                      class="keyword-tag"
                    >
                      {{ key }}
                    </el-tag>
                    <span
                      v-if="entry.keysecondary.length > 5"
                      class="more-keywords"
                    >
                      +{{ entry.keysecondary.length - 5 }}
                    </span>
                  </div>
                </div>
                <!-- 内容 -->
                <div class="worldbook-content">
                  {{ entry.content }}
                </div>
              </div>
            </el-collapse-transition>
          </div>
        </div>
      </el-collapse-transition>
    </InfoCard>

    <div ref="toolbar" class="messages-toolbar">
      <div class="browser-toolbar">
        <div
          class="role-filters"
          role="group"
          title="可多选，点击全部重置"
          aria-label="按角色筛选，可多选"
        >
          <button
            type="button"
            :aria-pressed="!selectedRoles.size"
            @click="selectedRoles.clear()"
          >
            全部 {{ unifiedMessages.length }}
          </button>
          <button
            v-for="(label, role) in roleLabels"
            :key="role"
            type="button"
            :class="`role-${role}`"
            :aria-pressed="selectedRoles.has(role)"
            :title="role === 'tool' ? '包含转为用户消息的工具结果' : undefined"
            :disabled="!roleCounts[role]"
            @click="toggleRole(role)"
          >
            {{ label }} {{ roleCounts[role] }}
          </button>
        </div>
        <div class="search-row">
          <el-input
            v-model="searchQuery"
            placeholder="搜索消息内容"
            aria-label="搜索消息内容"
            clearable
            :prefix-icon="Search"
            @keydown.enter.prevent="stepMatch($event.shiftKey ? -1 : 1)"
          />
          <template v-if="query">
            <span class="match-count" role="status"
              >{{ currentMatch + 1 }} / {{ hits.length }}</span
            >
            <el-button-group>
              <el-button
                size="small"
                aria-label="上一条匹配消息"
                :disabled="!hits.length"
                :icon="ArrowUp"
                @click="stepMatch(-1)"
              />
              <el-button
                size="small"
                aria-label="下一条匹配消息"
                :disabled="!hits.length"
                :icon="ArrowDown"
                @click="stepMatch(1)"
              />
            </el-button-group>
          </template>
        </div>
      </div>
      <nav ref="directory" class="anchors-row" aria-label="消息快速跳转">
        <button
          v-for="({ msg, index, match, excerpt }, position) in rows"
          :key="msg.key"
          type="button"
          class="anchor-chip"
          :class="[
            `role-${msg.asUser ? 'tool' : msg.role}`,
            { 'has-match': match >= 0 },
          ]"
          :aria-current="position === activeIndex"
          :title="excerpt"
          @click="goTo(position)"
        >
          <span>#{{ index + 1 }}</span>
          {{
            msg.asUser
              ? msg._mergedSources?.length
                ? "USER+TOOL"
                : "TOOL→USER"
              : roleCodes[msg.role]
          }}<template v-if="msg.isPendingInput"> · 待发送</template
          ><template v-else-if="msg.isCompressionNode"> · 摘要</template>
          <i v-if="match >= 0" aria-label="匹配" />
        </button>
      </nav>
    </div>
    <div ref="cards" class="messages-list">
      <div v-if="!rows.length" class="empty-messages">暂无上下文消息</div>
      <InfoCard
        v-for="({ msg, index, text, match }, position) in rows"
        :key="msg.key"
        :class="[
          'message-card',
          `role-${msg.role}`,
          {
            'pending-message-card': msg.isPendingInput,
            'current-match': match >= 0 && position === activeIndex,
          },
        ]"
      >
        <template #header>
          <div class="message-card-header">
            <div class="message-title">
              <!-- 根据角色显示不同头像 -->
              <Avatar
                v-if="msg.role === 'user' && !msg.asUser"
                :src="
                  msg.userIcon && msg.userIcon !== userInfo?.icon
                    ? msg.userIcon
                    : userAvatar
                "
                :alt="getRoleName(msg)"
                :size="24"
                shape="square"
                :radius="4"
              />
              <Avatar
                v-else-if="msg.role === 'assistant'"
                :src="getAssistantAvatarSrc(msg)"
                :alt="
                  msg.agentName ||
                  contextData.agentInfo.displayName ||
                  contextData.agentInfo.name ||
                  '助手'
                "
                :size="24"
                shape="square"
                :radius="4"
              />
              <el-icon
                v-else-if="msg.role === 'tool' || msg.asUser"
                class="tool-icon"
                ><Tools
              /></el-icon>
              <el-icon v-else class="system-icon">
                <Setting />
              </el-icon>
              <span class="message-role-name">
                {{ getRoleName(msg) }}
                #{{ index + 1 }}
              </span>
              <el-tag
                v-if="msg.asUser"
                size="small"
                type="warning"
                effect="plain"
                >{{
                  msg._mergedSources?.length ? "含工具结果" : "工具转用户"
                }}</el-tag
              >
              <el-button
                v-if="
                  msg.role === 'tool' &&
                  contextData.nativeRequestMessages?.length
                "
                link
                type="primary"
                size="small"
                @click="emit('showRequest')"
                >请求预览<el-icon><ArrowRight /></el-icon
              ></el-button>
              <!-- 摘要节点标识 -->
              <el-tag
                v-if="msg.isCompressionNode"
                size="small"
                type="info"
                effect="dark"
                class="compression-tag"
              >
                上下文摘要
              </el-tag>
              <!-- 待发送节点标识 -->
              <el-tag
                v-if="msg.isPendingInput"
                size="small"
                type="warning"
                effect="dark"
                class="pending-tag"
              >
                待发送
              </el-tag>
              <!-- 来源标签 -->
              <el-tag
                :type="getSourceTagType(msg.source)"
                size="small"
                effect="plain"
                class="source-tag"
              >
                {{ getSourceLabel(msg) }}
              </el-tag>
              <el-tooltip
                v-if="msg.dynamicMacros.length"
                :content="
                  msg.dynamicMacros.map((name) => `{{${name}}}`).join('、')
                "
                placement="top"
                :show-after="300"
              >
                <el-tag size="small" type="warning" effect="plain">
                  动态宏 · {{ msg.dynamicMacros.slice(0, 2).join("、") }}
                  <span v-if="msg.dynamicMacros.length > 2">
                    +{{ msg.dynamicMacros.length - 2 }}
                  </span>
                </el-tag>
              </el-tooltip>
            </div>
            <div class="header-tags">
              <el-tag
                v-if="msg.nonTextCount > 0"
                size="small"
                type="warning"
                effect="plain"
              >
                多模态 · {{ msg.nonTextCount }} 项非文本
              </el-tag>
              <span v-else class="content-type">文本</span>
              <el-tag
                v-if="msg.tokenCount !== undefined"
                size="small"
                type="success"
              >
                {{ msg.tokenCount.toLocaleString() }} tokens
              </el-tag>
              <el-tag size="small" type="info">
                {{ msg.charCount.toLocaleString() }} 字符
              </el-tag>
            </div>
          </div>
          <!-- 摘要详情 -->
          <div v-if="msg.isCompressionNode" class="compression-details">
            <span class="detail-item">
              <el-icon><ChatLineRound /></el-icon>
              压缩历史: {{ msg.originalMessageCount }} 条
            </span>
          </div>
        </template>
        <!-- 宏展开对比（待发送消息） -->
        <div
          v-if="msg.isPendingInput && msg.pendingInputOriginal"
          class="macro-diff-section"
        >
          <el-collapse>
            <el-collapse-item title="查看宏展开前的输入" name="macro">
              <div class="diff-text">{{ msg.pendingInputOriginal }}</div>
            </el-collapse-item>
          </el-collapse>
        </div>
        <div
          v-if="msg.isPendingInput && msg.pendingInputOriginal && text"
          class="content-type"
        >
          宏展开后
        </div>
        <div
          v-if="text"
          class="message-content"
          :class="{ 'is-summary': msg.isCompressionNode }"
        >
          <template v-if="match >= 0"
            >{{ text.slice(0, match)
            }}<mark>{{ text.slice(match, match + query.length) }}</mark
            >{{ text.slice(match + query.length) }}</template
          >
          <template v-else>{{ text }}</template>
        </div>
        <!-- 附件分析 -->
        <div
          v-if="remainingAttachments(msg).length"
          class="attachments-section"
        >
          <div class="attachments-title">附件</div>
          <div class="attachments-grid">
            <div
              v-for="(att, attIndex) in remainingAttachments(msg)"
              :key="attIndex"
              class="attachment-analysis"
            >
              <AttachmentCard
                :asset="castToAsset(att)"
                :all-assets="castToAssetArray(msg.attachments)"
                :token-count="att.tokenCount"
                :token-estimated="att.isEstimated"
                :token-error="att.error"
                :removable="false"
                size="small"
                :will-use-transcription="
                  getWillUseTranscription(att, msg.messageDepth)
                "
              />
            </div>
          </div>
        </div>
        <RequestMediaPreview
          :content="msg.content"
          :sources="msg.attachmentPreviews"
        >
          <template #original="{ sourceId }">
            <el-popover
              v-for="att in sourceAttachments(msg, sourceId)"
              :persistent="false"
              :key="att.id"
              trigger="click"
              width="auto"
            >
              <template #reference>
                <el-button text size="small">查看原附件</el-button>
              </template>
              <AttachmentCard
                :asset="castToAsset(att)"
                :all-assets="castToAssetArray(msg.attachments)"
                :removable="false"
                :show-transcription="false"
                size="large"
              />
              <div v-if="att.imageAnalysis" class="attachment-dimensions">
                {{ formatImageDimensions(att.imageAnalysis.original) }}
                · {{ formatBytes(att.imageAnalysis.original.size) }}
              </div>
            </el-popover>
          </template>
        </RequestMediaPreview>
      </InfoCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getContextDynamicMacros } from "../../utils/contextDynamicMacros";
import {
  describeContextMessageSource,
  type ContextMessageSource,
} from "../../utils/contextMessageSource";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import PresetCompositionSourceEditor from "@/tools/agent-manager/components/editors/PresetCompositionSourceEditor.vue";
import { computed, ref, watch } from "vue";
import {
  Setting,
  Tools,
  ChatLineRound,
  Key,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Search,
} from "@element-plus/icons-vue";
import { resolveProfileAvatarPath } from "@/tools/user-profile-manager/utils/profileAssetUtils";
import InfoCard from "@/components/common/InfoCard.vue";
import NativeToolDeclarations from "@/tools/tool-calling/components/NativeToolDeclarations.vue";
import { ChevronRight, WandSparkles } from "lucide-vue-next";
import ContextUsageOverview from "./ContextUsageOverview.vue";
import ToolDeliverySummary from "./ToolDeliverySummary.vue";
import Avatar from "@/components/common/Avatar.vue";
import AttachmentCard from "../AttachmentCard.vue";
import RequestMediaPreview from "./RequestMediaPreview.vue";
import {
  type ContextPreviewData,
  isVirtualPendingInputNode,
} from "../../../../shared/chat/context";
import type { Asset } from "@/types/asset-management";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import type { LlmMessageContent } from "@/llm-apis/common";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useModelMetadata } from "@/composables/useModelMetadata";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { useTranscriptionManager } from "../../composables/features/useTranscriptionManager";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { formatBytes } from "@/utils/fileUtils";
import { STWorldbookPosition } from "@/shared/worldbook/types";

const emit = defineEmits<{ showRequest: []; showAnalysis: [] }>();
const props = defineProps<{
  contextData: ContextPreviewData;
}>();

function formatImageDimensions(dimensions?: {
  width?: number;
  height?: number;
}) {
  return dimensions?.width && dimensions?.height
    ? `${dimensions.width} × ${dimensions.height} px`
    : "尺寸未知";
}

const userProfileStore = useUserProfileStore();
const stats = computed(() => props.contextData.statistics);
const userInfo = computed(
  () =>
    props.contextData.userInfo ??
    userProfileStore.getEffectiveProfile(
      props.contextData.agentInfo.userProfileId
    )
);
const userDisplayName = computed(
  () => userInfo.value?.displayName || userInfo.value?.name || ""
);
const userAvatar = computed(() => {
  const user = userInfo.value;
  return (
    (user?.id
      ? resolveProfileAvatarPath({ id: user.id, icon: user.icon })
      : user?.icon) || ""
  );
});
const { getProfileById } = useLlmProfiles();

// 世界书折叠状态
const worldbookExpanded = ref(false);
const expandedEntries = ref(new Set<number>());

function toggleEntryExpand(uid: number) {
  if (expandedEntries.value.has(uid)) {
    expandedEntries.value.delete(uid);
  } else {
    expandedEntries.value.add(uid);
  }
}

const isAllEntriesExpanded = computed(() => {
  if (!props.contextData.worldbookEntries?.length) return false;
  return (
    expandedEntries.value.size >= props.contextData.worldbookEntries.length
  );
});

function toggleAllEntries() {
  if (isAllEntriesExpanded.value) {
    expandedEntries.value.clear();
  } else {
    props.contextData.worldbookEntries?.forEach((entry) => {
      expandedEntries.value.add(entry.uid);
    });
    // 同时也确保大卡片是展开的
    worldbookExpanded.value = true;
  }
}

const { getModelIcon, getIconPath, getDisplayIconPath } = useModelMetadata();
const { computeWillUseTranscription } = useTranscriptionManager();

const editingSourceId = ref<string | null>(null);
const sourceStore = useAgentStore();
const compositionSources = computed(() => {
  const agent = sourceStore.getAgentById(props.contextData.agentInfo.id || "");
  const indices = new Set(
    props.contextData.presetMessages.map((message) => message.index)
  );
  return (agent?.presetMessages ?? []).filter(
    (message, index) => message.presetComposition && indices.has(index)
  );
});

const agentProfile = computed(() => {
  if (!props.contextData.agentInfo.profileId) return undefined;
  return getProfileById(props.contextData.agentInfo.profileId);
});

const profileName = computed(
  () =>
    props.contextData.agentInfo.profileName ||
    agentProfile.value?.name ||
    "未知配置"
);
const agentModel = computed(() => {
  if (!agentProfile.value || !props.contextData.agentInfo.modelId)
    return undefined;
  return agentProfile.value.models.find(
    (m) => m.id === props.contextData.agentInfo.modelId
  );
});

const modelDisplayName = computed(() => {
  // 1. 优先使用快照中的模型名称
  if (props.contextData.agentInfo.modelName) {
    return props.contextData.agentInfo.modelName;
  }
  // 2. 如果快照没有，再尝试从当前配置获取（用于兼容旧数据）
  if (agentModel.value) {
    return agentModel.value.name || agentModel.value.id;
  }
  // 3. 最终回退到使用 modelId
  return props.contextData.agentInfo.modelId;
});

const modelIcon = computed(() => {
  // 正常路径直接读取 profileId + modelId 对应的模型配置。
  const configuredIcon = agentModel.value
    ? getModelIcon(agentModel.value)
    : null;
  if (configuredIcon) return configuredIcon;

  // 配置已删除时，历史快照仍保留生成当时的图标。
  if (props.contextData.agentInfo.modelIcon) {
    return getDisplayIconPath(props.contextData.agentInfo.modelIcon);
  }

  // 仅旧数据按模型 ID 猜测；协议类型不能决定模型品牌。
  const { modelId } = props.contextData.agentInfo;
  if (modelId) {
    const iconPath = getIconPath(modelId);
    if (iconPath) {
      return getDisplayIconPath(iconPath);
    }
  }
  return null;
});

const providerIcon = computed(() => {
  // 优先使用从当前配置获取的渠道图标
  if (agentProfile.value) {
    return agentProfile.value.icon || agentProfile.value.logoUrl || null;
  }
  // 如果渠道被删除，回退到通过 providerType 匹配图标
  const { providerType } = props.contextData.agentInfo;
  if (providerType) {
    // 使用 providerType 作为 modelId 来匹配通用的提供商图标
    const iconPath = getIconPath(providerType);
    if (iconPath) {
      return getDisplayIconPath(iconPath);
    }
  }
  return null;
});

const agentDisplayName = computed(() => {
  const { agentInfo, chatHistory } = props.contextData;
  return (
    agentInfo.displayName ||
    agentInfo.name ||
    [...chatHistory]
      .reverse()
      .find((h) => h.role === "assistant" && h.agentName)?.agentName ||
    "未命名"
  );
});

/**
 * 获取备用的用户信息，用于填充预设消息中的用户身份
 * 优先级: 最后一个历史用户 > 全局用户配置
 */
const fallbackUserInfo = computed(() => {
  // 1. 尝试从历史记录中找到最后一个发言的用户
  const lastUserInHistory = [...props.contextData.chatHistory]
    .reverse()
    .find((h) => h.role === "user" && (h.userName || h.userIcon));
  if (lastUserInHistory) {
    return {
      name: lastUserInHistory.userName,
      icon: lastUserInHistory.userIcon,
    };
  }

  return userInfo.value
    ? { name: userDisplayName.value, icon: userAvatar.value }
    : null;
});

/**
 * 统一消息类型
 */
interface UnifiedMessage {
  key: string;
  role: ContextPreviewData["finalMessages"][number]["role"];
  asUser: boolean;
  content: string | LlmMessageContent[];
  text: string;
  charCount: number;
  nonTextCount: number;
  tokenCount?: number;
  source: ContextMessageSource["source"];
  sourceLabel: string;
  dynamicMacros: string[];
  // 用户信息（user 角色）
  userName?: string;
  userIcon?: string;
  // 智能体信息（assistant 角色）
  agentName?: string;
  agentIcon?: string;
  // 摘要信息
  isCompressionNode?: boolean;
  originalMessageCount?: number;
  // 附件（仅会话历史）
  attachments?: ContextPreviewData["chatHistory"][number]["attachments"];
  attachmentPreviews?: ContextPreviewData["finalMessages"][number]["_attachmentPreviews"];
  _mergedSources?: any[];
  // 消息深度（用于判断强制转写）
  messageDepth?: number;
  // 是否为待发送消息（虚拟节点）
  isPendingInput?: boolean;
  // 宏展开前的原始内容（待发送消息使用）
  pendingInputOriginal?: string;
}

function remainingAttachments(msg: UnifiedMessage) {
  const processed = new Set(
    msg.attachmentPreviews?.flatMap((source) =>
      source.contentIndices.length ? [source.id] : []
    )
  );
  return (msg.attachments ?? []).filter(
    (attachment) => !processed.has(attachment.id)
  );
}

function sourceAttachments(msg: UnifiedMessage, sourceId?: string) {
  return (msg.attachments ?? []).filter(
    (attachment) => attachment.id === sourceId
  );
}

/**
 * 将 finalMessages 与详细信息合并，生成统一的消息列表
 * 按照 finalMessages 的实际顺序显示，确保 index 准确
 */
const unifiedMessages = computed<UnifiedMessage[]>(() => {
  const { finalMessages, presetMessages, chatHistory } = props.contextData;

  // 建立预设消息索引 (index -> preset)
  const presetMap = new Map<number, (typeof presetMessages)[number]>();
  presetMessages.forEach((p) => presetMap.set(p.index, p));

  // 建立历史消息索引 (nodeId -> history)
  const historyMap = new Map<string, (typeof chatHistory)[number]>();
  chatHistory.forEach((h) => historyMap.set(h.nodeId, h));

  // 计算会话历史消息的深度映射
  // 深度 = 总消息数 - 1 - 当前索引（最后一条消息深度为 0）
  const historyDepthMap = new Map<string, number>();
  const totalHistoryCount = chatHistory.length;
  chatHistory.forEach((h, idx) => {
    const depth = totalHistoryCount - 1 - idx;
    historyDepthMap.set(h.nodeId, depth);
  });

  return finalMessages.map((finalMsg, i: number) => {
    const text = getDisplayContent(finalMsg.content);
    const baseMsg: UnifiedMessage = {
      key: `msg-${i}`,
      role: finalMsg.role,
      asUser:
        finalMsg.role === "user" &&
        (finalMsg._historyRole === "tool" ||
          !!finalMsg._mergedSources?.some(
            (source) => source._historyRole === "tool"
          )),
      content: finalMsg.content,
      text,
      charCount: text.length,
      nonTextCount: Array.isArray(finalMsg.content)
        ? finalMsg.content.filter((part) => part.type !== "text").length
        : 0,
      ...describeContextMessageSource(finalMsg),
      dynamicMacros: getContextDynamicMacros(finalMsg),
      // 真实反映管道处理后的附件状态
      attachments: finalMsg._attachments as any,
      attachmentPreviews: finalMsg._attachmentPreviews,
    };

    // 根据来源元数据进行匹配
    // 新增：处理合并后的消息
    if (finalMsg.sourceType === "merged" && finalMsg._mergedSources) {
      let totalTokenCount = 0;

      let userName: string | undefined;
      let userIcon: string | undefined;
      let agentName: string | undefined;
      let agentIcon: string | undefined;

      const mergedRole = finalMsg.role;

      for (const sourceMsg of finalMsg._mergedSources) {
        // 获取源数据对象 (Preset 或 History)
        let sourceData: any = null;

        if (
          sourceMsg.sourceType === "agent_preset" &&
          sourceMsg.sourceIndex !== undefined
        ) {
          sourceData = presetMap.get(sourceMsg.sourceIndex);
        } else if (
          sourceMsg.sourceType === "session_history" &&
          sourceMsg.sourceId
        ) {
          sourceData = historyMap.get(String(sourceMsg.sourceId));
        }

        if (sourceData) {
          // 1. 累加 Token
          if (sourceData.tokenCount) totalTokenCount += sourceData.tokenCount;

          // 2. 提取身份信息 (仅当尚未提取到时，优先取第一个非空的)
          if (mergedRole === "user") {
            if (!userName && sourceData.userName)
              userName = sourceData.userName;
            if (!userIcon && sourceData.userIcon)
              userIcon = sourceData.userIcon;
          } else if (mergedRole === "assistant") {
            // 注意：preset 数据结构中通常没有 agentName/Icon，访问 undefined 也没关系
            if (!agentName && sourceData.agentName)
              agentName = sourceData.agentName;
            if (!agentIcon && sourceData.agentIcon)
              agentIcon = sourceData.agentIcon;
          }
          // system 角色不需要提取名字头像
        }
      }

      const result: UnifiedMessage = {
        ...baseMsg,
        key: `merged-${i}`,
        tokenCount: totalTokenCount > 0 ? totalTokenCount : undefined,
        userName,
        userIcon,
        agentName,
        agentIcon,
        _mergedSources: finalMsg._mergedSources,
      };

      // 为合并后的 user 消息应用回退逻辑
      if (
        result.role === "user" &&
        !result.userName &&
        fallbackUserInfo.value
      ) {
        result.userName = fallbackUserInfo.value.name;
        result.userIcon = fallbackUserInfo.value.icon;
      }

      return result;
    } else if (
      finalMsg.sourceType === "agent_preset" &&
      finalMsg.sourceIndex !== undefined
    ) {
      const preset = presetMap.get(finalMsg.sourceIndex);
      if (preset) {
        const result: UnifiedMessage = {
          ...baseMsg,
          key: `preset-${preset.index}-${i}`,
          tokenCount: preset.tokenCount,
          source: "agent_preset",
          userName: preset.userName,
          userIcon: preset.userIcon,
        };

        // 为预设的 user 消息应用回退逻辑
        if (
          result.role === "user" &&
          !result.userName &&
          fallbackUserInfo.value
        ) {
          result.userName = fallbackUserInfo.value.name;
          result.userIcon = fallbackUserInfo.value.icon;
        }

        return result;
      }
    } else if (finalMsg.sourceType === "session_history" && finalMsg.sourceId) {
      const history = historyMap.get(String(finalMsg.sourceId));
      if (history) {
        return {
          ...baseMsg,
          key: `history-${history.nodeId}-${i}`,
          tokenCount: history.tokenCount,
          source: "session_history",
          userName: history.userName,
          userIcon: history.userIcon,
          agentName: history.agentName,
          agentIcon: history.agentIcon,
          isCompressionNode: history.isCompressionNode,
          originalMessageCount: history.originalMessageCount,
          // 继承 baseMsg 中从管道获取的附件状态，如果管道没提供（如未处理的消息），则回退到历史附件
          attachments: baseMsg.attachments || history.attachments,
          messageDepth: historyDepthMap.get(history.nodeId),
          // 通过 nodeId 前缀识别虚拟待发送节点
          isPendingInput: isVirtualPendingInputNode(history.nodeId),
          pendingInputOriginal: isVirtualPendingInputNode(history.nodeId)
            ? history.pendingInputOriginal
            : undefined,
        };
      }
    } else if (
      (finalMsg.sourceType === "depth_injection" ||
        finalMsg.sourceType === "anchor_injection") &&
      finalMsg.sourceIndex !== undefined
    ) {
      // 注入消息（归类为预设）
      const preset = presetMap.get(finalMsg.sourceIndex);
      if (preset) {
        return {
          ...baseMsg,
          key: `injection-${preset.index}-${i}`,
          tokenCount: preset.tokenCount,
          source: "agent_preset",
          userName: preset.userName,
          userIcon: preset.userIcon,
        };
      }
    }

    // 如果没有明确来源或匹配失败，保持基本信息
    return baseMsg;
  });
});

type MessageRole = UnifiedMessage["role"];
const roleLabels = {
  system: "系统",
  user: "用户",
  assistant: "助手",
  tool: "工具",
};
const roleCodes = {
  system: "SYS",
  user: "USER",
  assistant: "AI",
  tool: "TOOL",
};
const selectedRoles = ref(new Set<MessageRole>());
const roleCounts = computed(() => {
  const counts = { system: 0, user: 0, assistant: 0, tool: 0 };
  for (const msg of unifiedMessages.value) {
    counts[msg.role]++;
    if (msg.asUser) counts.tool++;
  }
  return counts;
});
function toggleRole(role: MessageRole) {
  const selected = selectedRoles.value;
  if (selected.has(role)) selected.delete(role);
  else selected.add(role);
}
const searchQuery = ref("");
const query = computed(() => searchQuery.value.trim().toLowerCase());
// 角色决定可见范围；搜索只标记命中位置，保留前后文与原序号。
const rows = computed(() =>
  unifiedMessages.value.flatMap((msg, index) => {
    if (
      selectedRoles.value.size &&
      !selectedRoles.value.has(msg.role) &&
      !(msg.asUser && selectedRoles.value.has("tool"))
    )
      return [];
    const { text } = msg;
    const match = query.value ? text.toLowerCase().indexOf(query.value) : -1;
    const start = Math.max(0, match - 12);
    const snippet = (start ? "…" : "") + text.slice(start, start + 100).trim();
    const excerpt =
      [
        getRoleName(msg),
        getSourceLabel(msg),
        msg.tokenCount != null
          ? `${msg.tokenCount.toLocaleString()} tokens`
          : `${msg.charCount.toLocaleString()} 字符`,
      ].join(" · ") + (snippet ? `\n${snippet}` : "");
    return [{ msg, index, text, match, excerpt }];
  })
);
const hits = computed(() =>
  rows.value.flatMap((row, i) => (row.match >= 0 ? [i] : []))
);
const activeIndex = ref(0);
const currentMatch = computed(() => hits.value.indexOf(activeIndex.value));
const reader = ref<HTMLElement>();
const toolbar = ref<HTMLElement>();
const cards = ref<HTMLElement>();
const directory = ref<HTMLElement>();
function goTo(position: number) {
  const pane = reader.value;
  const card = cards.value?.children[position] as HTMLElement | undefined;
  if (!pane || !card || !toolbar.value) return;
  activeIndex.value = position;
  const hit = card.querySelector("mark");
  const offset = hit
    ? hit.getBoundingClientRect().top - card.getBoundingClientRect().top
    : 0;
  const header = toolbar.value.offsetHeight;
  pane.scrollTop =
    card.offsetTop -
    header -
    8 +
    Math.max(0, offset - (pane.clientHeight - header) / 3);
}
function stepMatch(step: number) {
  const matches = hits.value;
  if (!matches.length) return;
  const next =
    step > 0
      ? (matches.find((i) => i > activeIndex.value) ?? matches[0])
      : ([...matches].reverse().find((i) => i < activeIndex.value) ??
        matches[matches.length - 1]);
  goTo(next);
}
function followReader() {
  const pane = reader.value;
  const items = cards.value?.children as
    HTMLCollectionOf<HTMLElement> | undefined;
  if (!pane || !toolbar.value || !items?.length || !rows.value.length) return;
  const top = pane.scrollTop + toolbar.value.offsetHeight + 12;
  let i = Math.min(activeIndex.value, items.length - 1);
  if (
    pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1 &&
    items[i]?.offsetTop >= top - 12
  )
    return;
  while (i > 0 && items[i].offsetTop > top) i--;
  while (i + 1 < items.length && items[i + 1].offsetTop <= top) i++;
  activeIndex.value = i;
}
watch(
  [query, selectedRoles],
  ([value], [oldValue]) => {
    if (hits.value.length) goTo(hits.value[0]);
    else if (value === oldValue) {
      activeIndex.value = 0;
      if (reader.value && toolbar.value && reader.value.scrollTop > 0) goTo(0);
      directory.value?.scrollTo(0, 0);
    }
  },
  { deep: true, flush: "post" }
);
watch(
  activeIndex,
  (index) => {
    const list = directory.value;
    const item = list?.children[index] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (
      item.offsetTop + item.offsetHeight >
      list.scrollTop + list.clientHeight
    )
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  },
  { flush: "post" }
);

/**
 * 获取 assistant 消息的头像路径
 * 处理历史消息中可能是文件名格式的 agentIcon
 */
function getAssistantAvatarSrc(msg: UnifiedMessage): string {
  // 如果消息有自己的 agentIcon
  if (msg.agentIcon) {
    // 检查是否需要解析（可能是文件名格式）
    // 但由于历史消息没有存储 agentId，我们无法正确解析
    // 只能尝试用当前 agent 的 id 来解析（假设是同一个 agent）
    const resolved = resolveAgentAvatarPath({
      id: props.contextData.agentInfo.id,
      icon: msg.agentIcon,
    });
    if (resolved) return resolved;
  }

  // 回退到当前 agent 的头像
  return (
    resolveAgentAvatarPath({
      id: props.contextData.agentInfo.id,
      icon: props.contextData.agentInfo.icon,
    }) || ""
  );
}

/**
 * 获取角色显示名称
 */
function getRoleName(msg: UnifiedMessage): string {
  if (msg.role === "system") {
    return "系统";
  }
  if (msg.role === "user") {
    return msg.asUser
      ? "用户"
      : msg.userName || userDisplayName.value || "用户";
  }
  if (msg.role === "assistant") {
    return (
      msg.agentName ||
      props.contextData.agentInfo.displayName ||
      props.contextData.agentInfo.name ||
      "助手"
    );
  }
  return "工具";
}

/**
 * 获取来源标签类型
 */
function getSourceTagType(
  source: UnifiedMessage["source"]
): "warning" | "success" | "info" {
  switch (source) {
    case "agent_preset":
      return "warning";
    case "session_history":
      return "success";
    default:
      return "info";
  }
}

/**
 * 获取来源标签文本
 */
function getSourceLabel(msg: UnifiedMessage): string {
  const count = msg._mergedSources?.length ?? 0;
  return count > 1 ? `${msg.sourceLabel} (合并 x${count})` : msg.sourceLabel;
}

/**
 * 获取显示内容（处理多模态内容）
 */
function getDisplayContent(content: string | LlmMessageContent[]): string {
  if (typeof content === "string") {
    return content;
  }
  // 多模态内容，提取文本部分
  return content
    .filter((part) => part.type === "text" && part.text)
    .map((part) => (part as { type: "text"; text: string }).text)
    .join("\n");
}

// 辅助函数：解决 template 中直接使用 as unknown as 导致的高亮错乱问题
//
// 上下文预览里的附件是管道产出的轻量副本（PipelineAttachment），
// 只有 id/type/name/metadata/source，缺少预览所需的
// path/thumbnailPath/originalPath/importStatus 等字段，直接强转后
// AttachmentCard 无法构造预览 URL（表现为附件无法查看）。
//
// 因此这里按 id 从资产库异步补全完整 Asset；补全失败时兜底把
// PipelineAttachment.source 映射为 Asset 的 path/inlineData。
const resolvedAssetMap = ref(new Map<string, Asset>());

watch(
  () => props.contextData,
  async (contextData) => {
    const ids = new Set<string>();
    for (const msg of contextData?.finalMessages || []) {
      for (const att of (msg as any)._attachments || []) {
        if (att?.id) ids.add(String(att.id));
      }
    }
    const map = new Map<string, Asset>();
    for (const id of ids) {
      try {
        const asset = await assetManagerEngine.getAssetById(id);
        if (asset) map.set(id, asset);
      } catch {
        // 忽略单个资产补全失败（可能已删除），由兜底映射处理
      }
    }
    resolvedAssetMap.value = map;
  },
  { immediate: true }
);

const castToAsset = (val: any): Asset => {
  const att = val as any;
  if (!att || typeof att !== "object") return att as Asset;

  // 优先使用资产库中的完整资产
  const resolved = att.id
    ? resolvedAssetMap.value.get(String(att.id))
    : undefined;
  if (resolved) return resolved;

  // 兜底：把管道附件的 source 映射为 Asset 的预览字段
  if (att.source && !att.path) {
    const source = att.source;
    return {
      ...att,
      path: source.kind === "asset-library" ? source.path : "",
      inlineData:
        source.kind === "inline"
          ? { base64: source.base64, mimeType: source.mimeType }
          : undefined,
    } as Asset;
  }
  return att as Asset;
};
const castToAssetArray = (val: any): Asset[] =>
  (Array.isArray(val) ? val : []).map((att) => castToAsset(att));

/**
 * 计算附件是否会使用转写
 * 在上下文分析器中，我们使用当前 Agent 的模型信息
 * @param asset 附件对象
 * @param messageDepth 消息深度（用于判断是否触发强制转写）
 */
const getWillUseTranscription = (
  asset: any,
  messageDepth?: number
): boolean => {
  // 确保 asset 有必要的字段
  if (!asset || typeof asset !== "object") {
    return true; // 无效资产，默认需要转写
  }

  const { modelId, profileId } = props.contextData.agentInfo;
  if (!modelId || !profileId) {
    return true; // 如果没有模型信息，默认需要转写
  }

  // 使用类型断言，因为上下文预览数据中的附件对象可能缺少某些字段
  // 但 computeWillUseTranscription 只需要 type、id、path 等基本字段
  // 这些字段在预览数据中应该都存在
  return computeWillUseTranscription(
    asset as Asset,
    modelId,
    profileId,
    messageDepth
  );
};

/**
 * 获取世界书条目位置的显示文本
 */
function getPositionLabel(
  position: STWorldbookPosition,
  depth?: number
): string {
  switch (position) {
    case STWorldbookPosition.BeforeChar:
      return "角色设定前";
    case STWorldbookPosition.AfterChar:
      return "角色设定后";
    case STWorldbookPosition.BeforeAN:
      return "作者注释前";
    case STWorldbookPosition.AfterAN:
      return "作者注释后";
    case STWorldbookPosition.Depth:
      return `深度 ${depth ?? 0}`;
    case STWorldbookPosition.BeforeEM:
      return "示例消息前";
    case STWorldbookPosition.AfterEM:
      return "示例消息后";
    case STWorldbookPosition.Outlet:
      return "Outlet";
    default:
      return "未知位置";
  }
}
</script>

<style scoped>
.structured-view .tool-delivery-overview {
  padding: 0;
  border: 0;
}
.tool-token-note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin: 12px 0 0;
}
.composition-source-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.structured-view {
  container-type: inline-size;
  height: 100%;
  position: relative;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--el-text-color-primary);
}
.structured-view > * {
  flex-shrink: 0;
  min-width: 0;
}
.structured-view > .native-tools-card :deep(.el-card__body),
.structured-view > .delivery-card :deep(.el-card__body) {
  padding: 4px 14px;
}
.structured-view > .worldbook-section-card :deep(.el-card__header) {
  padding: 8px 14px;
}
.worldbook-section-card .card-header {
  min-height: 24px;
  font-size: 13px;
  font-weight: 600;
}
.structured-view > .worldbook-section-card :deep(.el-card__body) {
  padding: 0 16px;
}
.worldbook-list {
  margin-bottom: 12px;
}
.context-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.35fr);
  align-items: center;
  gap: 12px 20px;
  padding: 4px 14px 2px;
  font-size: 14px;
}
.participant,
.model-info > span {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.participant > div:last-child {
  display: grid;
  min-width: 0;
  gap: 3px;
}
.participant > :first-child {
  flex-shrink: 0;
}
.context-header small,
.participant span {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.context-header strong,
.model-info b,
.participant span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.model-info {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 12px;
  align-items: center;
}
.model-info b {
  font-weight: 500;
}
.truncation {
  color: var(--el-color-warning);
  font-size: 13px;
}
.tool-icon {
  color: var(--el-color-warning);
  font-size: 18px;
}

.card-header {
  font-weight: bold;
  color: var(--el-text-color-primary);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.header-tags {
  display: flex;
  gap: 8px;
  align-items: center;
}

.messages-toolbar {
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--floating-container-bg, var(--container-bg));
  backdrop-filter: blur(var(--ui-blur));
  padding: 8px 14px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
}
.browser-toolbar,
.role-filters,
.search-row,
.anchors-row,
.anchor-chip {
  display: flex;
  align-items: center;
  gap: 6px;
}
.browser-toolbar,
.role-filters,
.anchors-row {
  flex-wrap: wrap;
}
.browser-toolbar {
  justify-content: space-between;
  gap: 8px 16px;
}
.search-row {
  flex: 1;
  min-width: min(100%, 260px);
  max-width: 360px;
}
.search-row .el-input {
  flex: 1;
  min-width: 0;
}
.match-count {
  font-size: 12px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
}
.role-filters button,
.anchor-chip {
  cursor: pointer;
  font: inherit;
  color: var(--el-text-color-regular);
  background: transparent;
  border: 1px solid var(--border-color);
  padding: 4px 9px;
  font-size: 12px;
  line-height: 1.45;
  border-radius: 5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.role-system {
  --role-color: var(--el-text-color-regular);
}
.role-user {
  --role-color: var(--el-color-success);
}
.role-assistant {
  --role-color: var(--el-color-primary);
}
.role-tool {
  --role-color: var(--el-color-warning);
}
.role-filters button:disabled {
  cursor: default;
  color: var(--el-text-color-placeholder);
}
.role-filters button[aria-pressed="true"],
.role-filters button:enabled:hover {
  color: var(--role-color, var(--el-color-primary));
  background: color-mix(in srgb, currentColor 12%, transparent);
  border-color: color-mix(in srgb, currentColor 55%, transparent);
}
.role-filters button[aria-pressed="true"] {
  font-weight: 600;
  box-shadow: inset 0 -2px currentColor;
}
.anchors-row {
  --chip-height: 24px;
  --chip-gap: 4px;
  max-height: calc(4 * var(--chip-height) + 3 * var(--chip-gap));
  overflow: auto;
  position: relative;
  margin-top: 6px;
  gap: var(--chip-gap);
}
.anchor-chip {
  height: var(--chip-height);
  gap: 4px;
  color: var(--role-color);
  border-color: color-mix(in srgb, currentColor 26%, transparent);
  background: color-mix(in srgb, currentColor 7%, transparent);
  padding: 2px 7px;
  font-weight: 600;
}
.anchor-chip span {
  color: var(--el-text-color-secondary);
  font-weight: 400;
}
.anchor-chip[aria-current="true"],
.anchor-chip:hover {
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 16%, transparent);
}
.anchor-chip[aria-current="true"] {
  box-shadow: inset 0 0 0 1px currentColor;
}
.anchor-chip.has-match {
  border-color: var(--el-color-warning);
}
.anchor-chip i {
  background: var(--el-color-warning);
  border-radius: 50%;
  width: 6px;
  height: 6px;
}
.anchor-chip:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}
.messages-list {
  min-width: 0;
}
.message-card + .message-card {
  margin-top: 8px;
}
.message-card :deep(.el-card__header) {
  padding: 7px 14px;
}
.messages-list .message-card :deep(.el-card__body) {
  padding: 10px 14px;
  overflow-wrap: anywhere;
}
.current-match {
  box-shadow: inset 0 0 0 1px var(--el-color-warning);
}
.message-content mark {
  color: inherit;
  background: color-mix(in srgb, var(--el-color-warning) 40%, transparent);
}
.empty-messages {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--el-text-color-secondary);
}
@container (max-width: 800px) {
  .context-header {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .model-info {
    grid-column: 1 / -1;
    grid-template-columns: auto minmax(0, 1fr) auto minmax(0, 1fr);
    gap: 6px 8px;
    font-size: 13px;
  }
  .search-row {
    max-width: none;
  }
  .card-header,
  .header-tags,
  .entry-header {
    flex-wrap: wrap;
  }
}

@container (max-width: 550px) {
  .model-info {
    grid-template-columns: auto minmax(0, 1fr);
  }
}
.content-type {
  font-size: 12px;
  font-weight: normal;
  color: var(--el-text-color-secondary);
}
.message-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-weight: bold;
  color: var(--el-text-color-primary);
  gap: 8px;
  flex-wrap: wrap;
}

.pending-message-card {
  border: 2px solid
    rgba(var(--el-color-warning-rgb), calc(var(--card-opacity, 1) * 0.6)) !important;
  background-color: rgba(
    var(--el-color-warning-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  ) !important;
}

.macro-diff-section {
  margin-bottom: 12px;
}

.diff-text {
  font-family: var(--el-font-family-monospace);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  padding: 8px;
  background-color: var(--el-fill-color-light);
  border-radius: 4px;
  max-height: 200px;
  overflow-y: auto;
}

.message-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.message-role-name {
  font-size: 14px;
}

.system-icon {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--el-fill-color);
  border-radius: 4px;
  color: var(--el-text-color-secondary);
}

.source-tag {
  margin-left: 4px;
}

.message-content {
  white-space: pre-wrap;
  color: var(--el-text-color-primary);
  overflow-wrap: anywhere;
  line-height: 1.7;
}

.message-content.is-summary {
  font-style: italic;
  color: var(--el-text-color-secondary);
  background-color: var(--el-fill-color-lighter);
  padding: 12px;
  border-radius: 4px;
  border: 1px solid var(--el-border-color-lighter);
}

.compression-tag {
  margin-left: 8px;
  font-weight: normal;
}

.compression-details {
  margin-top: 8px;
  display: flex;
  gap: 16px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 4px 8px;
  background-color: var(--el-fill-color-blank);
  border-radius: 4px;
  border: 1px dashed var(--el-border-color-lighter);
}

.detail-item {
  display: flex;
  align-items: center;
  gap: 4px;
}

.detail-item .el-icon {
  font-size: 14px;
}

.attachments-section {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.attachments-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
}

.attachments-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.attachment-analysis {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  max-width: 100%;
}

.attachment-dimensions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  color: var(--el-text-color-primary);
}

.dimension-label {
  margin-right: 6px;
  color: var(--el-text-color-secondary);
}

.dimension-size {
  color: var(--el-text-color-secondary);
  margin-left: 4px;
}

/* 世界书样式 */
.card-header.clickable {
  cursor: pointer;
  user-select: none;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.expand-icon {
  transition: transform 0.2s ease;
  font-size: 14px;
  color: var(--el-text-color-secondary);
}

.expand-icon.expanded {
  transform: rotate(90deg);
}

.expand-icon.small {
  font-size: 12px;
}

.worldbook-color {
  color: var(--el-color-warning);
}

.worldbook-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.worldbook-entry {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  overflow: hidden;
  background-color: var(--el-fill-color-blank);
}

.entry-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  cursor: pointer;
  user-select: none;
  background-color: var(--el-fill-color-light);
  transition: background-color 0.2s;
}

.entry-header:hover {
  background-color: var(--el-fill-color);
}

.entry-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.entry-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}

.entry-source-tag {
  opacity: 0.8;
}

.entry-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.entry-details {
  padding: 12px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.worldbook-keywords {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 12px;
}

.keyword-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.keyword-icon {
  font-size: 14px;
  color: var(--el-color-primary);
}

.keyword-label {
  font-weight: 500;
  min-width: 36px;
}

.keyword-tag {
  font-size: 11px;
}

.more-keywords {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
}

.worldbook-content {
  white-space: pre-wrap;
  word-wrap: break-word;
  color: var(--el-text-color-primary);
  max-height: 200px;
  overflow-y: auto;
  line-height: 1.6;
  font-size: 12px;
  background-color: var(--el-fill-color-lighter);
  padding: 10px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 30%, transparent);
}
</style>
