// Copyright 2025-2026 miaotouy(Github@miaotouy)

export type InputToolbarActionId =
  | "streaming"
  | "macro"
  | "slash-commands"
  | "attachment"
  | "stickers"
  | "text-attachment"
  | "knowledge"
  | "sessions"
  | "new-session"
  | "search"
  | "agent-parameters"
  | "temporary-model"
  | "tool-settings"
  | "input-settings"
  | "expand"
  | "complete"
  | "continuation-model"
  | "translate"
  | "compress"
  | "convert-paths"
  | "cleanup-placeholders"
  | "analyze-context"
  | "cut-draft"
  | "paste-draft"
  | "unlock-height";

export type InputToolbarStatusId =
  | "thinking-control"
  | "continuation-model"
  | "temporary-model"
  | "canvas"
  | "context-tokens"
  | "input-tokens";

/**
 * 布局版本。
 * v5：在附件后加入表情入口。
 * v4：默认将输入 Token 放在上下文 Token 左侧，旧版默认布局随之更新。
 * v3：旧布局补入思考强度快捷控件。
 * v2：聊天搜索与 Agent 参数从聊天区头部迁入输入框工具栏，
 * 升级时把这两个入口补进旧版已保存的固定动作列表。
 */
export const INPUT_TOOLBAR_LAYOUT_VERSION = 5;

/** Layout preferences for input actions, statuses and quick actions. */
export interface InputToolbarLayout {
  version: typeof INPUT_TOOLBAR_LAYOUT_VERSION;
  /** Unknown IDs are retained for forward/backward compatibility. */
  pinnedActionIds: string[];
  /** Enabled statuses, in display order. Unknown IDs are retained. */
  statusIds: string[];
  groupQuickActionsBySet: boolean;
}
