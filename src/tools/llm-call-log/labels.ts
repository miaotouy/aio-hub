// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  CallOperation,
  CallStatus,
  CallUsage,
} from "@/shared/runtime/call-logs";

export const statusLabels: Record<CallStatus, string> = {
  running: "进行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};
export const operationLabels: Record<CallOperation, string> = {
  chat: "对话",
  embedding: "Embedding",
  models: "模型发现",
  decision: "决策",
  rerank: "重排",
  transcription: "转写",
  image: "图片生成",
  audio: "音频生成",
  video: "视频生成",
  music: "音乐生成",
};
const tools: Record<string, string> = {
  "llm-chat": "AI 聊天",
  translator: "翻译",
  "media-generator": "媒体生成",
  "knowledge-base": "知识库",
  recall: "记忆检索",
  "llm-settings": "渠道设置",
  "settings-llm-service": "渠道设置",
  "embedding-playground": "Embedding 调试",
  "agent-manager": "智能体管理",
  "sub-agent": "子智能体",
  "git-committer": "Git 提交助手",
  "git-analyzer": "Git 分析",
  "web-distillery": "网页蒸馏",
  transcription: "转写",
};
const purposes: Record<string, string> = {
  chat: "正式对话",
  translate: "翻译",
  translation: "翻译",
  "regen-title": "生成标题",
  "tool-followup": "工具后续回合",
  "context-compress": "上下文压缩",
  "sub-agent": "子代理",
  "complete-input": "输入补全",
  "model-list": "获取模型列表",
  probe: "连通性探测",
  decision: "审批决策",
  embedding: "Embedding",
  "asset-description": "生成资产描述",
  transcription: "语音转写",
  "media-gen": "媒体生成",
  "session-naming": "创作会话命名",
  "media-generator-parameter-panel-diagnostics": "生成参数检查",
};
export const toolLabel = (id?: string) =>
  id ? (tools[id] ?? id) : "来源未标记";
export function purposeLabel(id?: string, operation?: CallOperation): string {
  const media: Record<string, string> = {
    image: "图片",
    video: "视频",
    speech: "语音",
    audio: "音频",
    music: "音乐",
  };
  if (id?.startsWith("prompt-optimization:")) {
    const kind = media[id.slice("prompt-optimization:".length)];
    return kind ? `${kind}提示词优化` : "提示词优化";
  }
  if (id === "media-gen" || id?.startsWith("media-gen:")) {
    const kind =
      media[id.slice("media-gen:".length)] ?? (operation && media[operation]);
    return kind ? `${kind}生成` : "媒体生成";
  }
  return id
    ? (purposes[id] ?? id)
    : operation
      ? operationLabels[operation]
      : "—";
}
export const failureLabel = (code?: string, received = false) =>
  code?.startsWith("HTTP_")
    ? `上游返回 HTTP ${code.slice(5)}`
    : (
        {
          TIMEOUT: "模型请求超时",
          CANCELLED: "请求已取消",
          CHANNEL_CONFIGURATION: "渠道或模型配置无效",
          KEY_UNAVAILABLE: "渠道没有可用密钥",
          UPSTREAM_INCOMPLETE: "上游响应未完成",
          INVALID_RESPONSE: "响应或工具参数解析失败",
          NETWORK: received ? "响应连接中断" : "上游网络连接失败",
          REQUEST_FAILED: "模型请求失败",
        } as Record<string, string>
      )[code ?? ""];
export const reasonLabel = (reason?: string) =>
  (
    ({
      output_started: "已经收到输出",
      non_retryable_error: "该错误无法重试",
      attempt_budget_exhausted: "已用完尝试次数",
      transient_error: "遇到临时错误",
    }) as Record<string, string>
  )[reason ?? ""];
const formatter = new Intl.NumberFormat("zh-CN");
export const number = (value?: number | null) =>
  value == null ? "—" : formatter.format(value);
export const ratio = (part: number, total: number) =>
  total ? `${((part / total) * 100).toFixed(1)}%` : "—";
export function cacheUsage(usage?: CallUsage): string {
  const parts: string[] = [];
  if (usage?.cacheRead != null && usage.cacheRead > 0) {
    const percentage =
      usage.input != null && usage.input > 0 && usage.cacheRead <= usage.input
        ? ` (${ratio(usage.cacheRead, usage.input)})`
        : "";
    parts.push(`缓存读取 ${number(usage.cacheRead)}${percentage}`);
  }
  if (usage?.cacheWrite != null && usage.cacheWrite > 0)
    parts.push(`缓存写入 ${number(usage.cacheWrite)}`);
  return parts.join(" · ");
}
export const duration = (ms?: number | null) =>
  ms == null
    ? "—"
    : ms < 1000
      ? `${number(Math.round(ms))} ms`
      : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
const full = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
export const stamp = (ms: number) => full.format(ms);
