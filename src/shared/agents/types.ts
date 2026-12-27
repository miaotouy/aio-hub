// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
import type { VariableConfig } from "@/shared/chat/types/sessionVariable";
import type { AgentKnowledgeAccess } from "@/shared/knowledge/types";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageRole } from "@/shared/chat/types/common";
import type { LlmParameters } from "@/shared/chat/llm";
import type { Asset } from "@/types/asset-management";
import type { ToolDisplayPreferences } from "../chat/tool-display";

/**
 * 资产类型
 */
export type AssetType = "image" | "audio" | "video" | "file";

/**
 * 资产用途
 */
export type AssetUsage = "inline" | "background";

/**
 * 资产附加选项
 */
export interface AssetOptions {
  autoplay?: boolean;
  loop?: boolean;
  muted?: boolean;
  /** 视频封面图的 handle/id */
  coverId?: string;
  /** 场景定位或样式控制 */
  style?: string;
}

/**
 * 资产分组定义
 *
 * 用于组织 Agent 的资产，提供分组的元数据信息。
 * 分组信息可用于 UI 展示和宏注入时的上下文说明。
 */
export interface AssetGroup {
  /** Stable across renames, distinct for a newly created group. */
  uid?: string;
  /** 分组标识符，如 "emojis", "bgm", "scenes" */
  id: string;
  /** 分组显示名称，如 "表情包", "背景音乐" */
  displayName: string;
  /** 分组描述（供 LLM 理解用途），如 "角色的各种表情贴纸" */
  description?: string;
  /** 分组图标（emoji 或图标路径） */
  icon?: string;
  /** 排序权重（数值越小越靠前） */
  sortOrder?: number;
}

/**
 * 智能体专属资产定义
 */
export interface AgentAsset {
  /** 条目身份。旧配置加载时补齐；改名、换组后仍供历史消息引用。 */
  entryId?: string;
  /** 唯一标识符（Handle），用于宏替换，如 "sticker_ok" */
  id: string;
  /** 相对路径，如 "assets/xxx.png" */
  path: string;
  /** 原始文件名 */
  filename: string;
  /** 旧档案按文件名选择立绘，换图后仍指向同一条目。 */
  legacyFilename?: string;
  /** 资产类型 */
  type: AssetType;
  /** 资产描述 */
  description?: string;
  /** 分组 */
  group?: string;
  /** 用途 */
  usage?: AssetUsage;
  /** 附加选项 */
  options?: AssetOptions;
  /** 文件大小（字节） */
  size?: number;
  /** MIME 类型 */
  mimeType?: string;
  /** 缩略图相对路径（如果有） */
  thumbnailPath?: string;
  /** 私有副本内容的 SHA-256（十六进制）。 */
  sha256?: string;
  /** 收藏时间，Unix 毫秒。 */
  collectedAt?: number;
  collectionSource?: "generated" | "manual" | "chat" | "workspace";
}

/** Recall 与 Knowledge binding 共用的展示分组。 */
export interface RetrievalBindingGroup {
  id: string;
  displayName: string;
  description?: string;
  icon?: string;
  sortOrder?: number;
}

export type RecallProfile = "semantic" | "associative";
export type RecallPresetId = "algorithmic" | "comprehensive";

/** Stage 3 后的思绪绑定。集合 ID 是唯一运行时目标，名称仅用于显示。 */
export interface RecallBinding {
  recallId: string;
  recallName: string;
  enabled: boolean;
  when?: "always" | "gate" | "turn" | "static";
  whenParams?: string[];
  limit?: number;
  minScore?: number;
  profile?: RecallProfile;
  /** Phase 5 起由版本化迁移写入；profile 仅保留作 legacy 输入。 */
  presetId?: RecallPresetId;
  group?: string;
}

export interface AgentRecallConfig {
  enabled: boolean;
  bindings: RecallBinding[];
  groups?: RetrievalBindingGroup[];
  autoInjectIfMacroMissing?: boolean;
  autoInjectPosition?: "context_head" | "before_last_user";
}

export interface AgentRecallSettings {
  /** Phase 5 的产品级检索预设；defaultProfile 仅保留作 legacy 输入。 */
  defaultPresetId?: RecallPresetId;
  defaultProfile?: RecallProfile;
  defaultLimit?: number;
  maxRecallChars?: number;
  defaultMinScore?: number;
  resultTemplate?: string;
  emptyText?: string;
  gateScanDepth?: number;
  enableCache?: boolean;
}

/**
 * 工具调用配置
 */
export interface ToolCallConfig {
  /** Format used to deliver enabled tools to the model. Unset keeps VCP text. */
  formatMode?: import("../chat/tool-delivery").ChatToolFormatMode;
  /** Share a search vocabulary across enabled native methods. */
  semanticSearch?: boolean;
  /** Allow isolated scripts to coordinate already delivered native functions. */
  nativeOrchestration?: boolean;
  enabled: boolean;
  skillAccess?: import("../skills/agent-access").AgentSkillAccess;
  /**
   * 执行模式
   * auto: 开启全局自动批准（具体工具是否自动取决于 autoApproveTools）
   * manual: 全手动模式，所有工具调用均需批准
   */
  mode: "auto" | "manual";
  /** 不审批，优先于 mode，保留授权与底层禁止规则。 */
  approveAll?: boolean;
  /** 工具启用状态 */
  toolToggles: Record<string, boolean>;
  /** 方法启用状态 (key: toolId_methodName) */
  methodToggles?: Record<string, boolean>;
  /** Native delivery preferences only. Authorization stays with methodToggles. */
  methodDelivery?: Record<string, "always" | "deferred">;
  /** 允许自动批准的工具列表 */
  autoApproveTools: Record<string, boolean>;
  /** 方法自动批准状态 (key: toolId_methodName) */
  autoApproveMethods?: Record<string, boolean>;
  /** 新发现工具是否默认启用 */
  defaultToolEnabled: boolean;
  /** 新发现工具是否默认开启自动批准 */
  defaultAutoApprove: boolean;
  maxIterations: number;
  /** 普通方法的默认执行时长（毫秒）；方法默认值和领域计时优先。旧值 0 使用 30 秒缺省值。 */
  timeout: number;
  parallelExecution: boolean;
  protocol?: "vcp";
  /**
   * 将工具角色转换为用户角色
   * 开启后，在发送给 LLM 时，tool 角色的消息将被转换为 user 角色
   */
  convertToolRoleToUser?: boolean;
  /**
   * 每个工具的特定配置快照
   * key: toolId, value: 该工具的配置对象
   */
  toolSettings?: Record<string, any>;
  /**
   * 宏缺失时是否允许自动注入到历史记录之前
   * 开启后，如果预设消息中未找到 {{tools}} 宏，系统会自动将工具定义注入到 chat_history 锚点之前
   */
  autoInjectIfMacroMissing?: boolean;
  /**
   * 工具或方法的描述覆盖
   * key: toolId 或 toolId:methodName
   */
  overrides?: Record<
    string,
    {
      enabled: boolean;
      displayName?: string;
      description?: string;
      example?: string;
    }
  >;
  /** 是否在结束时速率限制 */
  rateLimitEnabled?: boolean;
  /** API 请求频率限制（秒） */
  rateLimitInterval?: number;
  /**
   * AI 自动审批配置，支持 JEV 与普通 LLM 引擎。
   * 未定义视为禁用；位于 toolCallConfig 前缀下，自动被
   * SECURITY_SENSITIVE_AGENT_PATHS 的 KI-003 本地确认保护覆盖。
   */
  decisionArbitration?: import("@/services/decision-arbiter/types").DecisionArbitrationConfig;
}
/**
 * 子智能体调用配置
 *
 * 开启后，该智能体可以被 `sub-agent` 工具作为后台协作对象调用。
 * 该配置只声明“是否允许被调用”，具体调用权限仍受调用方的工具设置控制。
 */
export interface SubAgentConfig {
  enabled: boolean;

  /**
   * 模型绑定偏好策略：
   * - 'inherit_caller' (默认): 动态跟随调度方/父会话的模型配置，上下文成本低且开箱即用；
   * - 'prefer_self': 优先使用当前 Agent 自身配置的 profileId 与 modelId（用于特定能力的大模型特化）。
   */
  modelBindingMode?: "inherit_caller" | "prefer_self";

  /**
   * 允许的最大嵌套调用深度 (Max Delegation Depth)。
   * - 默认值: 1 (仅允许主智能体调度一级子智能体，子智能体不可继续派发)；
   * - 支持配置范围: 1 ~ 3；全局安全硬上限 clamp 至 3，杜绝不可控递归。
   */
  maxDelegationDepth?: number;

  /** 是否为系统内置的 Baseline Subagent（用于 UI 标识） */
  isBuiltinBaseline?: boolean;

  /**
   * 是否仅作为子智能体可见（在 Chat 主会话的可用智能体侧边栏/列表中隐藏）。
   * - 默认为 false；
   * - 内置内置预设（worker/task-runner/reviewer）默认置为 true，避免专项工作节点污染主聊天的日常角色列表；
   * - 用户可在智能体编辑器或 Subagent 控制面板中按需切换。
   */
  onlySubVisible?: boolean;
}

export const DEFAULT_SUB_AGENT_CONFIG: SubAgentConfig = {
  enabled: false,
  modelBindingMode: "inherit_caller",
  maxDelegationDepth: 1,
  isBuiltinBaseline: false,
  onlySubVisible: false,
};

/** 全局安全硬上限：maxDelegationDepth 的最大允许值。 */
export const MAX_DELEGATION_DEPTH_LIMIT = 3;

/**
 * Agent 扩展配置
 */
export interface AgentExtensionConfig {
  enabled: boolean;
  /** 扩展插件启用状态 (key: extensionId) */
  extensionToggles: Record<string, boolean>;
  /** 新发现扩展是否默认启用 */
  defaultExtensionEnabled: boolean;
}

export const DEFAULT_AGENT_EXTENSION_CONFIG: AgentExtensionConfig = {
  enabled: true,
  extensionToggles: {},
  defaultExtensionEnabled: true,
};

/**
 * 开局消息定义
 *
 * 不参与 presetMessages 上下文装配；创建会话时会被实例化为真实消息树节点。
 */
export interface GreetingMessage {
  /** 唯一标识，用于追踪同步来源 */
  id: string;
  /** UI 显示名称 */
  name?: string;
  /** 消息内容，创建/同步到会话时会执行宏展开 */
  content: string;
  /** 消息角色，通常为 assistant */
  role: Extract<MessageRole, "assistant" | "user">;
  /** 附件 */
  attachments?: Asset[];
}

/** 旧角色和导入包的缺省值，保留原有的文本投递与提示词布局。 */
export const DEFAULT_TOOL_CALL_CONFIG: ToolCallConfig = {
  enabled: false,
  mode: "auto",
  toolToggles: {},
  methodToggles: {},
  autoApproveTools: {},
  autoApproveMethods: {},
  defaultToolEnabled: false,
  defaultAutoApprove: false,
  maxIterations: 20,
  timeout: 30000,
  parallelExecution: false,
  protocol: "vcp",
  convertToolRoleToUser: true,
  toolSettings: {},
  autoInjectIfMacroMissing: false,
  overrides: {},
  rateLimitEnabled: false,
  rateLimitInterval: 0,
};

export function createNewAgentToolConfig(): ToolCallConfig {
  return {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    toolSettings: { "agent-assets": { allLibraries: true } },
    // Defaults for new roles only. Saved roles keep their delivery choices.
    methodDelivery: {
      "agent-assets_create_asset_group": "deferred",
      "agent-assets_update_asset_group": "deferred",
      "agent-assets_delete_asset_group": "deferred",
      "agent-assets_delete_assets": "deferred",
      "agent-assets_restore_assets": "deferred",
      "sub-agent_list_available_agents": "deferred",
      comfyui_publish_workflow: "deferred",
    },
    formatMode: "auto",
    autoInjectIfMacroMissing: true,
  };
}

export type PresetGroupSelectionMode = "checkbox" | "radio";

export interface PresetMessageGroup {
  /** 组的唯一标识符 */
  id: string;
  /** 组显示名称，如 "说话风格"、"当前场景" */
  name: string;
  /** 组描述（可选） */
  description?: string;
  /**
   * 选择模式
   * - checkbox: 多选，组内消息独立启用/禁用（默认）
   * - radio: 单选，组内同时最多只能有一条消息启用
   */
  selectionMode: PresetGroupSelectionMode;
  /**
   * 组整体开关
   * - true（默认）: 组启用
   * - false: 组禁用，组内所有消息不参与上下文构建
   */
  enabled: boolean;
}

/**
 * 智能体共有配置基础接口
 * 包含模板和实例都会使用的核心字段
 */
export interface AgentBaseConfig {
  /** Module-owned JSON configuration, preserved by Agent and preset exchange. */
  moduleConfig?: import("./module-contributions").AgentModuleConfig;
  /** 角色结构版本，由共享迁移器维护。 */
  agentSchemaVersion?: number;

  /**
   * 智能体自身的版本号
   * 用于用户识别和升级对比
   */
  agentVersion?: string;

  /**
   * 智能体名称（用作唯一标识符的一部分，也是宏替换的 ID）
   */
  name: string;

  /**
   * 显示名称（UI 显示优先使用，不影响宏替换）
   */
  displayName?: string;

  /**
   * 智能体描述
   */
  description?: string;

  /**
   * 智能体图标（emoji、图标路径或相对文件名）
   */
  icon?: string;

  /**
   * 预设消息序列
   *
   * 这是智能体的核心配置，用于构建对话的上下文基础。
   * 支持插入系统消息、用户示例、助手回答等，实现 Few-shot、角色扮演等高级功能。
   */
  presetMessages?: ChatMessageNode[];
  /** Sources explicitly managed by the preset, even after their anchor is deleted. */
  presetSources?: import("../chat/anchors").PresetSourceAnchor[];

  /**
   * 开局消息列表
   *
   * 独立于 presetMessages。创建会话时作为 root 的真实子节点插入，
   * 多个开局天然形成兄弟分支。
   */
  greetings?: GreetingMessage[];

  /**
   * 默认选中的开局消息 ID
   */
  defaultGreetingId?: string;

  /**
   * 在聊天界面显示的预设消息数量
   *
   * 从 chat_history 占位符位置开始，向前倒数 N 条预设消息显示在聊天列表中。
   * 这些消息作为开场白展示，类似于角色卡的问候语。
   */
  displayPresetCount?: number;

  /**
   * 参数配置
   * 按需加载模式下，详情加载前为 undefined
   */
  parameters?: LlmParameters;

  /**
   * LLM 思考块规则配置
   * 用于识别和渲染 LLM 输出中的思考过程（如 Chain of Thought）
   */
  llmThinkRules?: LlmThinkRule[];

  /**
   * 富文本渲染器样式配置
   * 用于自定义该智能体回复的 Markdown 样式
   */
  richTextStyleOptions?: RichTextRendererStyleOptions;
  /** 角色自己的 Chat 外观与当前方案。 */
  chatAppearance?: import("../chat/appearance").AppearanceBook;

  /** 流式文字特效；省略或 inherit 时跟随聊天全局设置。 */
  streamEffect?:
    import("@/shared/rich-text/stream-effects").StreamEffect | "inherit";

  /** 工具与记录展示。省略的项目跟随聊天全局设置。 */
  toolDisplay?: ToolDisplayPreferences;
  /** @deprecated 旧配置中的工具调用详情折叠偏好。 */
  defaultToolCallCollapsed?: boolean;

  /**
   * 虚拟时间配置
   * 用于设定智能体的虚拟时间流逝规则
   */
  virtualTimeConfig?: {
    /** 虚拟基准时间 (ISO 8601) */
    virtualBaseTime: string;
    /** 现实基准时间 (ISO 8601) */
    realBaseTime: string;
    /** 时间流速倍率 (默认为 1.0) */
    timeScale?: number;
  };

  /**
   * 筛选标签
   * 用于在UI中进行分组和筛选
   */
  tags?: string[];

  /**
   * 智能体分类
   * 使用预定义的枚举类型，不支持自定义
   */
  category?: AgentCategory;

  /**
   * 正则管道配置
   * 用于对消息内容进行动态清洗、格式转换等
   */
  regexConfig?: import("@/shared/chat/chat-regex").ChatRegexConfig;

  /**
   * 交互行为配置
   */
  interactionConfig?: {
    /**
     * 按钮点击发送时是否创建新分支
     * true: 创建新分支
     * false/undefined: 追加到当前对话末尾
     */
    sendButtonCreateBranch?: boolean;
    /**
     * 默认媒体音量 (0-100)
     * 用于调节该智能体输出音频的初始音量权重
     */
    defaultMediaVolume?: number;
  };

  /**
   * 智能体资产分组定义
   * 定义资产的分组元数据，如显示名称、描述等
   */
  assetGroups?: AssetGroup[];

  /**
   * 智能体专属资产
   */
  assets?: AgentAsset[];

  /**
   * 关联的世界书 ID 列表
   */
  worldbookIds?: string[];

  /**
   * 关联的快捷操作组 ID 列表
   */
  quickActionSetIds?: string[];

  /**
   * 世界书覆盖设置
   */
  worldbookSettings?: {
    /** 是否禁用递归扫描 */
    disableRecursion?: boolean;
    /** 默认扫描深度 */
    defaultScanDepth?: number;
  };

  /** Knowledge 资料访问权限；授权不会触发自动检索或目录注入。 */
  knowledgeAccess?: AgentKnowledgeAccess;

  /** Stage 3 思绪绑定配置。 */
  recallConfig?: AgentRecallConfig;

  /** Stage 3 思绪检索设置。 */
  recallSettings?: AgentRecallSettings;

  /** 工具调用配置 */
  toolCallConfig?: ToolCallConfig;

  /** 子智能体调用配置 */
  subAgentConfig?: SubAgentConfig;

  /** 环境增强配置 */
  extensionConfig?: AgentExtensionConfig;

  /**
   * 视觉化输出指南
   * 用于指导 LLM 如何使用 HTML/CSS/JS 进行视觉化输出
   */
  visualGuideline?: string;

  /** 会话变量配置 */
  variableConfig?: VariableConfig;

  /** 预设消息组定义 */
  presetGroups?: PresetMessageGroup[];
}

/**
 * 智能体（Agent）- 包含完整的对话预设配置
 *
 * 智能体是模型、系统提示词、参数等配置的集合，
 * 用户可以创建多个预设智能体（如"编程助手"、"翻译专家"等），
 * 并在会话中快速切换
 */
export interface ChatAgent extends AgentBaseConfig {
  /** 本机唯一的可读素材命名空间，仓储分配。 */
  shortId?: string;
  /** 允许此角色读取的本机素材库。省略 groupIds 表示全库，空数组表示未选组。 */
  assetLibraries?: { agentId: string; groupIds?: string[] }[];
  /** 开启跨库工具后，单独选择列入素材宏的分组。 */
  assetListLibraries?: { agentId: string; groupIds?: string[] }[];
  /** Local reminder baseline, independent of the editable author version. */
  presetOrigin?: {
    id: string;
    baseVersion: string;
    skippedVersion?: string;
  } | null;
  /** 当前编辑快照的仓储版本；创建与导出数据省略此字段。 */
  repositoryRevision?: number;
  /**
   * 智能体的唯一标识符 (运行时生成的 UUID)
   */
  id: string;

  /**
   * 历史头像列表（相对文件名）
   * 用于在头像选择器中快速显示，由系统自动维护
   */
  avatarHistory?: string[];

  /**
   * 使用的 Profile ID
   */
  profileId: string;

  /**
   * 使用的模型 ID
   */
  modelId: string;

  /**
   * 绑定的用户档案 ID（可选）
   * 如果设置，则覆盖全局默认的用户档案
   */
  userProfileId?: string | null;

  /**
   * 创建时间
   */
  createdAt: string;

  /**
   * 最后使用时间
   */
  lastUsedAt?: string;
}

/**
 * 智能体预设模板（从配置文件加载）
 *
 * 预设是一个智能体的模板，不包含具体的 profileId 和 modelId。
 * 用户在创建智能体时，可以从预设中选择一个作为起点，然后指定使用的模型。
 */
export interface AgentPreset extends AgentBaseConfig {
  /** 模板列表优先级，数值越大越靠前；缺省为 0，同级保持原顺序。 */
  priority?: number;
  /** 使用模板前需要安装的随包技能。仅用于模板准备。 */
  builtinSkillIds?: string[];
  /**
   * 预设的唯一标识符（通常为文件名，如 "translator"）
   */
  id: string;

  /**
   * 预设的简短描述（在模板中通常是必填的）
   */
  description: string;

  /**
   * 预设的图标（推荐使用 Emoji）
   */
  icon: string;

  /**
   * 预设消息序列（在模板中通常是必填的）
   */
  presetMessages: ChatMessageNode[];
}

/**
 * 智能体编辑/创建数据
 * 剔除系统生成的只读字段
 */
export type AgentEditData = Omit<ChatAgent, "id" | "createdAt" | "lastUsedAt">;

/**
 * 智能体分类枚举
 */
export enum AgentCategory {
  Assistant = "assistant", // 智能助手
  Character = "character", // 虚拟角色
  Expert = "expert", // 领域专家
  Creative = "creative", // 创意伙伴
  Workflow = "workflow", // 工作流
  Other = "other", // 其他
}

/**
 * 智能体分类显示名称映射
 */
export const AgentCategoryLabels: Record<AgentCategory, string> = {
  [AgentCategory.Assistant]: "智能助手",
  [AgentCategory.Character]: "虚拟角色",
  [AgentCategory.Expert]: "领域专家",
  [AgentCategory.Creative]: "创意伙伴",
  [AgentCategory.Workflow]: "工作流",
  [AgentCategory.Other]: "其他",
};
