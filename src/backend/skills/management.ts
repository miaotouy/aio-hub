// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createSkillAgentTool } from "./agent-tool";
import {
  SkillManager,
  type SkillHost,
} from "../../background-runtime/skills/skill-manager";
import {
  SKILL_QUERY_COMMANDS,
  SKILL_TASK_COMMANDS,
  SKILL_MANAGEMENT_TOOL_ID,
} from "../../shared/runtime/skills";
import type { JsonValue } from "../../shared/runtime/tools";
import { ToolRuntimeError, type ToolService } from "../tools/types";

export type SkillManagementPorts = Omit<SkillHost, "root">;
/** One queue, preparation-workspace set and process owner per application. */
export function createSkillTools(
  root: string,
  ports: SkillManagementPorts
): ToolService[] {
  let manager: SkillManager | undefined;
  const management: ToolService = {
    id: SKILL_MANAGEMENT_TOOL_ID,
    name: "技能管理",
    description: "扫描、安装及管理技能资源",
    async start() {
      manager = new SkillManager({ ...ports, root });
      await manager.updateInstalledBuiltins();
    },
    methods: [...SKILL_QUERY_COMMANDS, ...SKILL_TASK_COMMANDS].map(
      (command) => ({
        ...((SKILL_QUERY_COMMANDS as readonly string[]).includes(command)
          ? { kind: "query" as const }
          : {}),
        ...((SKILL_QUERY_COMMANDS as readonly string[]).includes(command)
          ? { defaultTimeoutMs: 120000 }
          : { timeoutPolicy: "domain" as const }),
        metadata: {
          name: command,
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        // Resource contents and execution environments remain in their domain files.
        summarizeRequest: () => null,
        async invoke(args, context) {
          context.signal.throwIfAborted();
          if (!manager)
            throw new ToolRuntimeError(
              "SKILL_UNAVAILABLE",
              "技能管理服务尚未启动，请重试"
            );
          if (command === "get_skill_agent_catalog") {
            const { manifests } = await manager.agentCatalog(context.signal);
            return manifests.map(({ name, description, source }) => ({
              name,
              description,
              source,
            }));
          }
          if (command === "get_skill_settings")
            return (await manager.settings.read(
              context.signal
            )) as unknown as JsonValue;
          if (command === "save_skill_settings")
            return await manager.settings.save(args);
          return ((await manager.run(command, args, context.signal)) ??
            null) as JsonValue;
        },
      })
    ),
    async dispose() {
      const owner = manager;
      manager = undefined;
      await owner?.shutdown();
    },
  };
  return [
    management,
    createSkillAgentTool(() => {
      if (!manager)
        throw new ToolRuntimeError(
          "SKILL_UNAVAILABLE",
          "技能服务尚未启动，请重试"
        );
      return manager;
    }),
  ];
}
