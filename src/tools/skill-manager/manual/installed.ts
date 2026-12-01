// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

export const installed = group(
  "installed",
  "已安装技能与技能包",
  "选择「已安装」。",
  [
    action(
      "installed.filter",
      "搜索与筛选技能",
      "在左侧输入搜索词或选择来源。",
      "按名称、描述和来源筛选技能。",
      {
        inputs: [
          field("搜索"),
          field("来源", undefined, { options: ["全部", "内置", "用户安装"] }),
        ],
      }
    ),
    action(
      "installed.select",
      "查看技能说明",
      "点击左侧技能。",
      "右侧显示「概览说明」，可继续切换「环境变量」「文件目录」。"
    ),
    action(
      "installed.toggle",
      "启用 / 禁用技能",
      "选择技能，切换右上角启用开关。",
      "保存该技能的启用状态；智能体还需在自己的技能页绑定它。",
      { persistence: "立即保存技能配置。" }
    ),
    action(
      "installed.bundle-toggle",
      "启用 / 禁用技能包",
      "切换左侧技能包分组的开关。",
      "整包可用性随之变化，包内单项禁用状态独立保留。",
      { condition: "已有已安装技能包。", persistence: "立即保存技能配置。" }
    ),
    action(
      "installed.bundle-collapse",
      "展开 / 收起技能包",
      "点击技能包分组标题。",
      "切换包内技能列表的显示。"
    ),
    action(
      "installed.bundle-uninstall",
      "卸载技能包",
      "打开技能包标题右侧菜单，选择卸载。",
      "删除该包及包内全部技能。",
      {
        condition: "已有已安装技能包。",
        confirmation: "确认提示中点击「确定」；取消保留技能包。",
        persistence: "确认后删除包目录并刷新列表。",
      }
    ),
  ],
  { sources: ["src/tools/skill-manager/components/SkillListPanel.vue"] }
);

export const files = group(
  "files",
  "说明、文件与目录",
  "在「已安装」中选择技能。",
  [
    action(
      "files.overview",
      "阅读概览说明",
      "选择「概览说明」。",
      "阅读 SKILL.md 正文及技能附加能力。",
      {
        sources: ["src/tools/skill-manager/components/SkillDetailOverview.vue"],
      }
    ),
    action(
      "files.directory",
      "打开所在目录",
      "点击详情右上角「打开所在目录」。",
      "在系统文件管理器中定位技能目录。"
    ),
    action(
      "files.edit",
      "查看 / 编辑文件",
      "选择「文件目录」，点击 SKILL.md、脚本或资源文件。",
      "打开文件编辑器；可编辑时点击「保存修改」写入文件。修改 SKILL.md 后点击页面「刷新」重扫。",
      {
        kind: "dialog",
        sources: [
          "src/tools/skill-manager/components/SkillDetailFiles.vue",
          "src/tools/skill-manager/components/SkillDetailPanel.vue",
        ],
        persistence:
          "文件编辑器中显式保存；取消关闭编辑器。source 为 builtin 的模板只读，已安装副本的文件会随资料版本更新被替换。",
      }
    ),
    action(
      "files.rename",
      "重命名技能",
      "点击技能名称旁的铅笔，输入名称后点击勾号或按 Enter。",
      "修改技能名称并刷新详情。",
      {
        condition: "来源为用户且未标记为内置的技能。",
        inputs: [field("新技能名称")],
        persistence: "确认名称后提交；叉号或 Esc 取消本次改名。",
      }
    ),
    action(
      "files.reset",
      "重置为内置默认版本",
      "点击详情右上角「重置为内置默认版本」。",
      "用当前内置模板整体替换说明、脚本和资源，清除撤下的旧文件，保留已保存的 .env。",
      {
        condition: "来自内置源的技能。",
        confirmation: "在「重置确认」中点击「确定重置」。",
        persistence: "确认后重装并刷新；启用状态和智能体绑定保留。",
      }
    ),
    action(
      "files.uninstall",
      "卸载技能",
      "点击详情右上角「卸载技能」。",
      "删除该技能目录并刷新列表。",
      {
        condition: "技能来源为 user，包括从内置安装的用户副本。",
        confirmation: "在「卸载确认」中点击「卸载」；此操作会删除目录。",
        persistence: "确认后删除已安装副本。",
      }
    ),
  ],
  { sources: ["src/tools/skill-manager/components/SkillDetailPanel.vue"] }
);

export const environment = group(
  "environment",
  "环境变量",
  "在「已安装」中选择技能，切换「环境变量」。",
  [
    action(
      "environment.edit",
      "填写环境变量",
      "在示例定义的变量项中填写值，或点击「添加自定义变量」。",
      "编辑变量名和值；可删除自定义行。",
      {
        inputs: [field("变量名"), field("变量值")],
        persistence: "编辑表单草稿，点击「保存配置」才写入 .env。",
      }
    ),
    action(
      "environment.save",
      "保存环境变量",
      "点击「保存配置」。",
      "合并变量并保存到该技能的 .env，脚本执行时自动注入。",
      {
        persistence:
          "显式保存到 .env；发生读取或版本冲突时保留错误提示，按需重新加载后合并。",
      }
    ),
    action(
      "environment.sync",
      "同步变量项",
      "点击「同步变量项」。",
      "从 .env.example 补充缺少的变量，并重新加载表单。",
      {
        condition: "技能提供 .env.example，且环境变量已成功加载。",
        persistence: "立即写入 .env 并重新加载；先保存需要保留的表单修改。",
      }
    ),
    action(
      "environment.reset",
      "还原默认值",
      "点击「还原默认值」。",
      "将示例定义的变量恢复为 .env.example 默认值，自定义变量保留。",
      {
        condition: "技能提供 .env.example。",
        confirmation: "点击「确定还原」。",
        persistence: "确认后立即写入 .env 并重新加载表单。",
      }
    ),
    action(
      "environment.reload",
      "重新加载环境变量",
      "出现环境变量错误后点击「重新加载环境变量」。",
      "重新读取环境变量，检查并合并需要保留的草稿。",
      { condition: "环境变量读取或保存出现错误。" }
    ),
  ],
  { sources: ["src/tools/skill-manager/components/SkillDetailEnv.vue"] }
);
