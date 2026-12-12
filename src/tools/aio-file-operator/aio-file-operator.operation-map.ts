// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { action, group } from "../../shared/manual/builders";
import type { ManualOperationMap } from "../../shared/manual/types";
import definition from "./aio-file-operator.definition";

const tool = "src/tools/aio-file-operator";
const security = `${tool}/components/SecurityConfigPanel.vue`;
const settings = `${tool}/composables/useFileOperator.ts`;

export default {
  summary:
    "配置 Agent 文件访问范围和覆盖策略，在聊天使用文件或媒体资产，并从审计记录排查文件调用。",
  operations: [
    group(
      "file-operator",
      definition.name,
      "从工具导航打开「文件交互工具」。",
      [
        group(
          "paths",
          "文件访问边界与写入策略",
          "查看左侧「安全边界与规则配置」。",
          [
            action(
              "paths.allow",
              "添加允许目录",
              "在「白名单模式」下输入或选择项目目录，也可拖入目录，然后点「添加允许目录」。",
              "允许文件操作访问所列目录及其子目录。标有「工作目录」的位置供工具保存转换产物和中间文件。",
              {
                persistence:
                  "添加后保存。点「重置默认」会立即恢复默认目录列表。",
              }
            ),
            action(
              "paths.rules",
              "查看路径规则",
              "在「黑名单模式」查看「黑名单与安全规则」中设置的路径。",
              "该模式默认允许所列限制以外的目录。死区禁止访问，审批区要求人工确认。只想开放一个项目时，在白名单模式添加该目录。"
            ),
            action(
              "paths.write",
              "设置大小限制与同名文件处理",
              "在「单文件大小上限」和「文件覆盖策略」修改选项。",
              "大小限制按单个文件检查。「从不覆盖」会为同名写入文件编号，复制或移动遇到已有目标时保留目标并提示改路径。",
              { persistence: "更改后自动保存。" }
            ),
          ],
          {
            sources: [
              security,
              settings,
              "src/backend/file-operator/settings.ts",
            ],
          }
        ),
        group(
          "chat-files",
          "在聊天读取项目文件和媒体",
          "进入当前智能体的编辑器，在「能力与执行 → 工具与方法」找到「文件交互工具」。",
          [
            action(
              "chat-files.methods",
              "为角色开启需要的文件方法",
              "开启工具调用，展开「文件交互工具」，按任务开启需要的读取、搜索、写入或其他方法，再保存智能体。",
              "角色可使用已启用的方法。实际操作还会检查路径、大小、覆盖和审批策略。",
              {
                location: { path: "/agent-manager" },
                sources: [
                  "src/tools/agent-manager/components/agent-editor/sections/ToolCallingSection.vue",
                  "src/backend/file-operator/runtime.ts",
                ],
              }
            ),
            action(
              "chat-files.run",
              "在聊天指定文件范围和输出位置",
              "告诉智能体需要读取的项目目录、要核对的内容，以及成品应保存的位置。出现审批时核对文件路径和覆盖意图。",
              "按当前角色权限操作指定路径。被拦截时回到工具配置核对允许目录和路径规则，也可以重新选择工作范围。",
              {
                location: { path: "/llm-chat" },
                sources: [
                  "src/backend/file-operator/runtime.ts",
                  "src/backend/file-operator/file-access.ts",
                ],
              }
            ),
            action(
              "chat-files.media",
              "查看聊天媒体或取得本机文件路径",
              "启用「查看资产媒体」以查看内容，或启用「查询媒体文件路径」以定位原文件。回到聊天发送附件，或让角色使用本轮生成回执中的资产。",
              "媒体访问只接受当前聊天上下文可访问的图片、音频或视频。取得的是运行 AIO Hub 机器上的位置；复制或编辑仍按相应权限。提示本轮无法访问时，重新发送附件。",
              {
                location: { path: "/llm-chat" },
                sources: ["src/backend/file-operator/inspect-media.ts"],
              }
            ),
          ]
        ),
        group(
          "audit",
          "文件操作审计与排错",
          "打开右侧「操作审计日志」。收起时点侧边栏文字展开。",
          [
            action(
              "audit.inspect",
              "查看调用参数和失败原因",
              "确认左侧「启用操作审计日志」已开，再在右侧查看相关调用的时间、方法、参数和结果。",
              "用记录中的路径与失败原因核对目录、覆盖和单文件大小限制。读取失败可用提示中的「刷新日志」。"
            ),
            action(
              "audit.clear",
              "清空文件操作审计",
              "点击审计面板头部的「清空日志」。",
              "清除文件交互的审计记录。",
              { confirmation: "点击即清空。" }
            ),
          ],
          { sources: [`${tool}/components/AuditLogPanel.vue`, settings] }
        ),
      ],
      {
        kind: "workspace",
        location: { path: definition.path },
        sources: [`${tool}/AioFileOperator.vue`],
      }
    ),
  ],
  workflows: [
    {
      id: "read-project-files-from-chat",
      label: "让智能体读取指定项目目录",
      goal: "给角色设置访问范围，核对一次本地文件调用。",
      steps: [
        { operation: "paths.allow", instruction: "在白名单添加本次项目目录。" },
        {
          operation: "chat-files.methods",
          instruction: "给角色启用所需读取或搜索方法。",
        },
        {
          operation: "chat-files.run",
          instruction: "在聊天说明目标和目录，出现审批时检查路径。",
        },
        {
          operation: "audit.inspect",
          instruction: "需要核对实际操作或失败原因时查看审计。",
        },
      ],
    },
    {
      id: "inspect-media-from-chat",
      label: "让智能体查看聊天里的媒体资产",
      goal: "让角色检查刚发送或刚生成的媒体。",
      steps: [
        {
          operation: "chat-files.methods",
          instruction: "为角色启用「查看资产媒体」。",
        },
        {
          operation: "chat-files.media",
          instruction: "发送媒体或引用本轮生成结果，说明要核对的细节。",
        },
      ],
    },
  ],
} satisfies ManualOperationMap;
