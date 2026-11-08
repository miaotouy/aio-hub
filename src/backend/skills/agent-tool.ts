// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SkillManager } from "../../background-runtime/skills/skill-manager";
import {
  SKILL_AGENT_TOOL_ID,
  SKILL_MANAGEMENT_TOOL_ID,
} from "../../shared/runtime/skills";
import type { ToolMethodDescriptor } from "../../shared/runtime/tools";
import { ToolRuntimeError } from "../tools/types";
import type { ToolMethod, ToolService } from "../tools/types";
const parameter = (name: string, description: string, required = true) => ({
  name,
  description,
  required,
  type: "string",
});
const shared: ToolMethodDescriptor[] = [
  {
    name: "skill_read_file",
    displayName: "读取 Skill 文件",
    description:
      "读取已启用 Skill 资源索引中的文本文件，包括 SKILL.md、参考文档和代码。",
    parameters: [
      parameter("skill_id", "技能名称"),
      parameter("path", "资源索引中的相对路径"),
    ],
    agentCallable: true,
    returnType: "string",
  },
  {
    name: "skill_list_dir",
    displayName: "列出 Skill 目录",
    description: "浏览已启用 Skill 资源索引中的文件和子目录。",
    parameters: [
      parameter("skill_id", "技能名称"),
      parameter("sub_dir", "索引中的子目录，省略时列出根目录", false),
    ],
    agentCallable: true,
    returnType: "string",
  },
  {
    name: "skill_run_script",
    displayName: "执行 Skill 私有脚本",
    description:
      "运行已启用 Skill 的 scripts/ 中公开脚本，使用后台保存的引擎和环境变量。脚本使用宿主账户权限；将文档中的 npx 示例转换为已公开脚本及参数。",
    parameters: [
      parameter("skill_id", "技能名称"),
      parameter("script_name", "scripts/ 下的脚本相对路径"),
      parameter("args", "按字面值拆分的命令行参数", false),
    ],
    agentCallable: true,
    returnType: "string",
  },
];
/** Shares files, configuration and process ownership with the human workspace service. */
export function createSkillAgentTool(owner: () => SkillManager): ToolService {
  return {
    id: SKILL_AGENT_TOOL_ID,
    name: "Skill 系统工具",
    description: "激活已启用技能并按需读取资源、执行脚本",
    dependencies: [SKILL_MANAGEMENT_TOOL_ID],
    methods: [],
    async getMethods(signal) {
      const { config, manifests } = await owner().agentCatalog(signal);
      if (!config.enabled) return [];
      const methods: ToolMethodDescriptor[] = [
        ...shared,
        ...manifests.map((manifest) => ({
          name: "activate_" + manifest.name,
          displayName: "激活: " + manifest.name,
          description: [
            `激活技能 "${manifest.name}"。`,
            manifest.description,
            manifest.scripts.length
              ? "可用脚本: " +
                manifest.scripts
                  .map((script) => script.relativePath.slice(8))
                  .join(", ")
              : "",
            manifest.files.length
              ? "可用文件: " + manifest.files.length + " 个"
              : "",
            "调用后返回完整指令和资源索引。",
          ]
            .filter(Boolean)
            .join("\n"),
          agentCallable: true,
          parameters: [],
          returnType: "string",
        })),
      ];
      return methods.map(
        (metadata) =>
          ({
            metadata,
            timeoutMs: metadata.name === "skill_run_script" ? 1800000 : 120000,
            // Omit input summaries; task results retain the accepted disclosure or execution result.
            summarizeRequest: () => null,
            invoke: (args, context) => {
              if (context.agent && !metadata.name.startsWith("activate_")) {
                if (!context.authorizeMethod)
                  throw new ToolRuntimeError(
                    "AGENT_POLICY_UNAVAILABLE",
                    "技能权限尚未就绪，请重新发起调用"
                  );
                context.authorizeMethod("activate_" + String(args.skill_id));
              }
              return owner().agentInvoke(metadata.name, args, context.signal);
            },
          }) satisfies ToolMethod
      );
    },
  };
}
