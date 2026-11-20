// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

const retired = new Map<string, string>([
  ["directory-tree", "目录树"],
  ["dir-search", "目录搜索"],
  ["git-analyzer", "Git 分析"],
  ["ffmpeg-tools", "FFmpeg 工作台"],
  ["content-deduplicator", "文件内容查重"],
  ["directory-janitor", "目录清理"],
  ["regex-applier", "正则处理"],
  ["json-formatter", "JSON 格式化"],
  ["data-filter", "数据筛选"],
  ["text-diff", "文本差异对比"],
]);

export function retiredAgentToolName(id: string): string | undefined {
  return retired.get(id);
}
