// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualOperationMap } from "../../shared/manual/types";
import { action, group } from "../../shared/manual/builders";
import { environment, files, installed } from "./manual/installed";
import { discover, install, scan } from "./manual/install";

export default {
  summary:
    "管理已安装技能、从本地或网络安装技能，配置环境变量、外部扫描与内置资料更新。给智能体使用时还需在智能体编辑器绑定技能并开放 Skill 系统工具。",
  operations: [
    group(
      "skills",
      "技能管理",
      "从工具导航打开「技能管理」。",
      [
        group("availability", "启用与刷新", "使用页面顶部操作栏。", [
          action(
            "availability.master",
            "启用技能",
            "切换「启用技能」开关。",
            "更新技能系统总开关。",
            { persistence: "立即保存配置；有保存错误时使用状态栏重试。" }
          ),
          action(
            "availability.refresh",
            "刷新技能列表",
            "点击「刷新」。",
            "重新加载配置，扫描用户技能与已启用外部路径，更新选中技能详情。"
          ),
          action(
            "availability.retry",
            "处理配置保存失败",
            "在状态栏点击「重试保存」或「保存更改」。",
            "重新提交当前配置。",
            {
              condition: "配置有保存错误或待保存修改。",
              persistence: "提交成功后配置生效。",
            }
          ),
          action(
            "availability.reload",
            "重新加载技能配置",
            "点击配置状态栏「重新加载」。",
            "从已保存配置重新加载。",
            {
              condition: "状态栏显示错误或待保存修改。",
              persistence: "重新加载会替换当前配置草稿，先保留需要合并的修改。",
            }
          ),
        ]),
        installed,
        files,
        environment,
        install,
        discover,
        scan,
      ],
      {
        kind: "workspace",
        location: { path: "/skill-manager" },
        sources: ["src/tools/skill-manager/components/SkillManagerPage.vue"],
      }
    ),
  ],
  workflows: [
    {
      id: "install-builtin",
      label: "安装一个内置技能",
      goal: "安装随应用提供的技能，供智能体绑定。",
      steps: [
        { operation: "availability.master", instruction: "开启技能总开关。" },
        {
          operation: "discover.install",
          instruction: "在「获取技能」选择需要的技能并安装。",
        },
        {
          operation: "installed.select",
          instruction:
            "在「已安装」阅读说明，确认所需环境变量；随后在智能体大厅的编辑器中绑定技能，并启用工具调用和 Skill 系统工具。",
        },
      ],
    },
    {
      id: "install-local",
      label: "安装本地技能或技能包",
      goal: "把目录或 ZIP 中的技能装入应用。",
      steps: [
        {
          operation: "install.local",
          instruction: "识别来源并检查名称，单技能点击安装。",
        },
        {
          operation: "install.bundle",
          instruction: "来源为技能包时，检查冲突提示，选择要安装的项并确认。",
        },
      ],
    },
    {
      id: "configure-env",
      label: "配置技能环境变量",
      goal: "为技能脚本填写并保存运行变量。",
      steps: [
        {
          operation: "installed.select",
          instruction: "选择技能，阅读概览说明。",
        },
        {
          operation: "environment.edit",
          instruction: "切换「环境变量」，填写需要的变量。",
        },
        { operation: "environment.save", instruction: "点击「保存配置」。" },
      ],
    },
    {
      id: "scan-external",
      label: "使用其他工具目录中的技能",
      goal: "添加外部技能扫描范围。",
      steps: [
        { operation: "scan.external", instruction: "开启外部兼容扫描。" },
        {
          operation: "scan.custom",
          instruction: "按需添加自定义路径，或打开已知工具路径的开关。",
        },
        {
          operation: "availability.refresh",
          instruction: "刷新列表后查看扫描结果。",
        },
      ],
    },
    {
      id: "reset-builtin",
      label: "恢复内置技能资料",
      goal: "恢复当前内置版本的说明、脚本和资源。",
      steps: [
        {
          operation: "installed.select",
          instruction: "选择来自内置源的技能。",
        },
        {
          operation: "files.reset",
          instruction: "确认重置范围后执行，已保存环境变量保留。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
