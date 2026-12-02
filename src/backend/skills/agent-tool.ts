// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SkillManager } from "../../background-runtime/skills/skill-manager";
import {
  SKILL_AGENT_TOOL_ID,
  SKILL_MANAGEMENT_TOOL_ID,
} from "../../shared/runtime/skills";
import {
  isSkillBindingId,
  skillBinding,
} from "../../shared/skills/agent-access";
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
    name: "skill_get",
    displayName: "读取技能说明",
    description:
      "返回已绑定技能的完整指令、实际目录和资源索引，供按需搜索和读取。",
    parameters: [parameter("skill_id", "技能名称")],
    agentCallable: true,
    approval: "always",
    returnType: "string",
  },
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
      parameter(
        "args",
        "命令行参数；完整 JSON 对象或数组按一个参数传递",
        false
      ),
    ],
    agentCallable: true,
    returnType: "string",
  },
  {
    name: "skill_create",
    displayName: "创建技能",
    description:
      "创建共享用户技能。提供含同名 name 和 description 的完整 SKILL.md，创建后在智能体设置中选择绑定。",
    parameters: [
      parameter("skill_id", "新技能名称"),
      parameter("content", "完整 SKILL.md"),
    ],
    approval: "always",
    agentCallable: true,
    returnType: "object",
  },
  {
    name: "skill_update",
    displayName: "修改技能",
    description:
      "修改已绑定的共享用户技能，支持 SKILL.md 和 references/ 下的 Markdown、文本文件。",
    parameters: [
      parameter("skill_id", "技能名称"),
      parameter("path", "相对路径"),
      parameter("content", "完整文本内容"),
    ],
    approval: "always",
    agentCallable: true,
    returnType: "object",
  },
];
/** Shares files, configuration and process ownership with the human workspace service. */
export function createSkillAgentTool(owner: () => SkillManager): ToolService {
  return {
    id: SKILL_AGENT_TOOL_ID,
    name: "Skill 系统工具",
    description: "读取和使用已绑定技能",
    dependencies: [SKILL_MANAGEMENT_TOOL_ID],
    methods: [],
    async getMethods(signal) {
      const { config } = await owner().settings.read(signal);
      if (!config.enabled) return [];
      return shared.map(
        (metadata) =>
          ({
            metadata,
            defaultTimeoutMs:
              metadata.name === "skill_run_script" ? 1800000 : 120000,
            completionBound: true,
            summarizeRequest: () => null,
            async invoke(args, context) {
              const agent = context.agent;
              const method = metadata.name;
              const id = args.skill_id;
              if (!agent || !isSkillBindingId(id))
                throw new ToolRuntimeError(
                  "SKILL_ACCESS_DENIED",
                  "请选择已保存智能体及有效的技能名称"
                );
              const access = agent.skills;
              const binding = skillBinding(access, id);
              if (
                method === "skill_create"
                  ? access?.allowCreate !== true
                  : !binding
              )
                throw new ToolRuntimeError(
                  "SKILL_ACCESS_DENIED",
                  "请先在智能体的技能页授予此权限"
                );
              if (method === "skill_create" || method === "skill_update") {
                if (method === "skill_update" && access?.allowUpdate !== true)
                  throw new ToolRuntimeError(
                    "SKILL_ACCESS_DENIED",
                    "请先在智能体的技能页开启修改权限"
                  );
                const { manifests } = await owner().agentCatalog(
                  context.signal
                );
                if (
                  method === "skill_update" &&
                  !manifests.some(
                    (skill) => skill.name === id && skill.source === "user"
                  )
                )
                  throw new ToolRuntimeError(
                    "SKILL_WRITE_FORBIDDEN",
                    "仅可修改已绑定且独立安装的用户技能"
                  );
                const file = method === "skill_create" ? "SKILL.md" : args.path;
                const content = args.content;
                if (
                  typeof file !== "string" ||
                  typeof content !== "string" ||
                  Buffer.byteLength(content) > 1024 * 1024
                )
                  throw new ToolRuntimeError(
                    "INVALID_ARGUMENTS",
                    "请提供相对路径和不超过 1 MiB 的文本"
                  );
                await context.requestApproval(
                  {
                    kind: "permission",
                    title:
                      method === "skill_create"
                        ? "创建共享技能"
                        : "修改共享技能",
                    details: {
                      技能: id,
                      文件: file,
                      影响范围:
                        "共享用户技能；已绑定此技能的智能体可以读取修改后的内容",
                    },
                  },
                  context.signal,
                  true
                );
                await owner().agentWrite(
                  method,
                  id,
                  file,
                  content,
                  context.signal
                );
                return {
                  skillId: id,
                  source: "user",
                  bound: method === "skill_update" || !!binding,
                  message:
                    method === "skill_create" && !binding
                      ? "已创建共享用户技能。可在智能体的技能页绑定。"
                      : "共享用户技能已保存。",
                };
              }
              if (method === "skill_get") {
                const autoApprove =
                  agent.skillApprovalMode === "auto" &&
                  (binding?.autoApprove ?? agent.autoApproveSkillGet);
                if (!autoApprove)
                  await context.requestApproval(
                    {
                      kind: "tool",
                      title: "读取技能说明",
                      details: { 技能: id },
                    },
                    context.signal
                  );
              }
              return owner().agentInvoke(method, args, context.signal);
            },
          }) satisfies ToolMethod
      );
    },
  };
}
