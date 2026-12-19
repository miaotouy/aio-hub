// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, field, group } from "../../../shared/manual/builders";

export const install = group(
  "install",
  "安装技能",
  "点击页面右上角「安装技能」。",
  [
    action(
      "install.local",
      "从本地目录 / ZIP 安装",
      "选择「从本地目录」，选择或拖入技能目录、SKILL.md 或 ZIP 包。",
      "识别技能后显示名称和说明。单个技能可调整安装名称。",
      {
        inputs: [
          field("技能来源", "包含 SKILL.md 的目录、SKILL.md 文件或 ZIP。"),
          field("安装名称", "已有同名技能时更换名称。"),
        ],
        persistence: "识别阶段准备安装内容；点击「安装」才写入技能目录。",
      }
    ),
    action(
      "install.git",
      "从 Git 仓库安装",
      "选择「从 Git 仓库」，填写仓库 URL，点击「安装」。",
      "克隆并识别技能；识别为技能包时进入勾选界面。",
      {
        inputs: [
          field("Git 仓库 URL"),
          field("安装名称", "可选，留空使用默认名称。"),
        ],
        persistence: "单技能识别后执行安装；技能包在「确认安装」后写入。",
      }
    ),
    action(
      "install.url",
      "从 URL 安装",
      "选择「从 URL」，填写 ZIP 下载链接，点击「安装」。",
      "下载并解压识别技能；技能包进入勾选界面。",
      {
        inputs: [field("ZIP 下载链接"), field("安装名称", "可选。")],
        persistence: "单技能识别后执行安装；技能包需继续确认。",
      }
    ),
    action(
      "install.bundle",
      "选择技能包中的技能",
      "识别到技能包后，勾选要安装的技能，可使用「全选」「全不选」。",
      "只安装勾选的技能；返回可重新选择来源。",
      {
        condition: "来源被识别为技能包，至少勾选一项。",
        confirmation:
          "检查标注「已存在，安装将覆盖」的项目，点击「确认安装」。",
        persistence: "确认后安装勾选项，已有冲突项会覆盖。",
      }
    ),
  ],
  {
    kind: "dialog",
    sources: ["src/tools/skill-manager/components/SkillInstallDialog.vue"],
  }
);

export const discover = group(
  "discover",
  "获取内置技能",
  "选择「获取技能」。",
  [
    action(
      "discover.search",
      "搜索可安装技能",
      "在顶部输入关键词，或点击刷新。",
      "按名称、说明筛选随应用提供的内置技能。"
    ),
    action(
      "discover.install",
      "安装内置技能",
      "点击技能卡片上的安装按钮。",
      "将随包模板安装为用户数据目录中的副本，刷新后可在「已安装」查看。",
      {
        condition: "该内置技能尚未安装。",
        persistence:
          "安装后后台启动时按模板资料版本自动更新，保留 .env、启用状态与智能体绑定。",
      }
    ),
  ],
  { sources: ["src/tools/skill-manager/components/SkillDiscoveryPanel.vue"] }
);

export const scan = group(
  "scan",
  "扫描设置与脚本环境",
  "选择「扫描设置」。",
  [
    action(
      "scan.engine",
      "配置脚本引擎",
      "点击「配置脚本引擎」，前往「设置 → 运行环境」。",
      "在「进程与脚本」设置各类脚本使用的解释器。",
      {
        persistence: "点击「保存」后，所有技能共用这套引擎配置。",
        sources: [
          "src/views/Settings/environment/ProcessEnvironmentSettings.vue",
        ],
      }
    ),
    action(
      "scan.external",
      "开启外部兼容扫描",
      "开启「外部兼容扫描」。",
      "显示已知工具路径与自定义路径；首次开启的已知路径需要逐项启用。",
      { persistence: "立即保存；回到页面点击「刷新」重新扫描。" }
    ),
    action(
      "scan.known",
      "选择已知工具路径",
      "切换已知工具路径右侧开关。",
      "将该目录加入或移出外部扫描范围。",
      {
        condition: "外部兼容扫描已开启。",
        persistence: "立即保存；点击页面「刷新」重新扫描。",
      }
    ),
    action(
      "scan.custom",
      "添加 / 修改 / 删除自定义路径",
      "点击「添加自定义路径」，输入完整目录，设置开关；垃圾桶可移除路径。",
      "更新外部扫描目录列表。",
      {
        condition: "外部兼容扫描已开启。",
        inputs: [field("Skill 目录的完整路径"), field("启用")],
        persistence:
          "增删、开关和输入变更时保存；移除扫描项保留原目录文件。点击页面「刷新」重扫。",
      }
    ),
  ],
  { sources: ["src/tools/skill-manager/components/SkillScanSettings.vue"] }
);
