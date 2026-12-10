// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { shellPreference } from "../host/process-execution";
import { scriptEngines } from "../../shared/runtime/process-settings";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { SkillManifest } from "../../shared/skills/types";
/** Disclosure includes the resolved skill directory for file-tool search and reads. */
export function skillInstruction(
  manifest: SkillManifest,
  settings: ToolArguments,
  platform: NodeJS.Platform
): string {
  const parts = [
    `<skill_context id="skill:${manifest.name}">`,
    `## ${manifest.name}`,
    `技能目录（绝对路径）: ${JSON.stringify(manifest.basePath)}`,
    manifest.instructions,
  ];
  if (manifest.files.length) {
    parts.push(
      "\n### 可用文件",
      '> 已启用文件交互工具时，可先调用 `aio-file-operator.search_content`：directoryPath 使用上面的技能目录，query 使用具体关键词，extensions 可设为 ["md"]。这是字面文本搜索，可按需更换关键词。',
      "> 根据返回的 directoryPath 与 relativePath 拼接绝对路径，调用 `aio-file-operator.read_file`；startLine / endLine 从 1 开始且包含两端。短文可整篇读取，长文按命中位置读取完整章节，保留操作入口、前置条件和保存方式。文件访问遵循文件工具的权限规则。",
      `> 读取文件请调用 \`skill:system.skill_read_file\`（skill_id="${manifest.name}"，path="文件相对路径"）`
    );
    // Large manuals already provide navigation in SKILL.md; disclose their
    // directory entry points and let file search/list_dir expand on demand.
    const files =
      manifest.files.length > 50
        ? manifest.files.filter((file) => !file.relativePath.includes("/"))
        : manifest.files;
    for (const file of files)
      parts.push(
        `- \`${file.relativePath}\` (${(file.size / 1024).toFixed(1)} KB)`
      );
    if (manifest.files.length > 50) {
      const directories = new Map<string, number>();
      for (const file of manifest.files) {
        const directory = file.relativePath.split("/")[0];
        if (directory === file.relativePath) continue;
        directories.set(directory, (directories.get(directory) ?? 0) + 1);
      }
      for (const [directory, count] of directories)
        parts.push(`- \`${directory}/\`（${count} 个文件，按需搜索或浏览）`);
    }
    parts.push(
      `> 可使用 \`skill:system.skill_list_dir\` 浏览子目录（skill_id="${manifest.name}"）`
    );
  }
  if (manifest.scripts.length) {
    parts.push(
      "\n### 可用脚本",
      `> 执行脚本请调用 \`skill:system.skill_run_script\`（skill_id="${manifest.name}"，script_name="scripts/ 下的相对路径"，args="命令行参数或完整 JSON"）`
    );
    for (const script of manifest.scripts)
      parts.push(
        `- \`${script.relativePath.slice(8)}\`: ${script.description || `[${script.language}] 执行脚本`}`
      );
  }
  const nativePlatform =
    platform === "win32"
      ? "windows"
      : platform === "darwin"
        ? "macos"
        : platform;
  const shell = shellPreference(settings, platform);
  const engines = Object.values(scriptEngines).map(({ field, label }) => {
    const command = settings[field];
    return `${label}: ${typeof command === "string" && command ? command.split(/[\\/]/).pop() : "自动检测"}`;
  });
  parts.push(
    "\n### 宿主环境信息",
    `- 操作系统: ${os.type()} ${os.release()} (${nativePlatform})`,
    `- 系统架构: ${os.arch()}`,
    `- 默认 Shell: ${shell}；命令独立执行，路径使用宿主绝对路径。`,
    `- 脚本引擎: ${engines.join("；")}`,
    "- 调用脚本请使用 skill:system.skill_run_script；原生命令使用相应文件或进程工具。",
    "- Skill 中的 npx 示例需按已公开的脚本和工具参数转换调用。",
    "</skill_context>"
  );
  return parts.join("\n");
}
