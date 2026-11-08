// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { resolveTerminalEnvironment } from "../../shared/skills/host-environment";
import type { SkillManifest } from "../../tools/skill-manager/types";
import type { SkillManagerConfig } from "../../shared/runtime/skill-settings";
/** Disclosure is derived from saved domain state, with no absolute resource or runtime paths. */
export function skillInstruction(
  manifest: SkillManifest,
  config: SkillManagerConfig,
  platform: NodeJS.Platform
): string {
  const parts = [
    `<skill_context id="skill:${manifest.name}">`,
    `## ${manifest.name}`,
    manifest.instructions,
  ];
  if (manifest.files.length) {
    parts.push(
      "\n### 可用文件",
      `> 读取文件请调用 \`skill:system.skill_read_file\`（skill_id="${manifest.name}"，path="文件相对路径"）`
    );
    for (const file of manifest.files)
      parts.push(
        `- \`${file.relativePath}\` (${(file.size / 1024).toFixed(1)} KB)`
      );
    parts.push(
      `> 可使用 \`skill:system.skill_list_dir\` 浏览子目录（skill_id="${manifest.name}"）`
    );
  }
  if (manifest.scripts.length) {
    parts.push(
      "\n### 可用脚本",
      `> 执行脚本请调用 \`skill:system.skill_run_script\`（skill_id="${manifest.name}"，script_name="scripts/ 下的相对路径"，args="命令行参数"）`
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
  const terminal = resolveTerminalEnvironment(
    nativePlatform,
    config.terminalPreferences
  );
  const basename = (command: string, fallback: string) =>
    command.split(/[\\/]/).pop() || fallback;
  const runtime = config.runtimeSettings;
  parts.push(
    "\n### 宿主环境信息",
    `- 操作系统: ${os.type()} ${os.release()} (${nativePlatform})`,
    `- 系统架构: ${os.arch()}`,
    `- 默认 Shell: ${terminal.shellDesc}`,
    `- 命令链接: ${terminal.chainStyle}`,
    `- 路径风格: ${terminal.pathStyle}`,
    `- 运行时命令: ${basename(runtime.javascript.command, "bun / node (自动检测)")}, ${basename(runtime.python.command, nativePlatform === "windows" ? "python / python3 (自动检测)" : "python3 / python (自动检测)")}, ${basename(runtime.shell.command, "bash (自动检测)")}, ${basename(runtime.powershell.command, nativePlatform === "windows" ? "powershell / pwsh (自动检测)" : "pwsh / powershell (自动检测)")}`,
    "- 调用脚本请使用 skill:system.skill_run_script；原生命令使用相应文件或进程工具。",
    "- Skill 中的 npx 示例需按已公开的脚本和工具参数转换调用。",
    "</skill_context>"
  );
  return parts.join("\n");
}
