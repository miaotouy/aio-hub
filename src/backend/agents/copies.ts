// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  AgentRepositoryError,
  validateAgentDocument,
  type AgentRepository,
} from "./repository";
import { inspectAssetLayout } from "./asset-layout";
import type { AgentPrivateAssets } from "./private-assets";
import { FileOperationLanes } from "../file-operator/lanes";
import {
  applicationPath,
  absoluteFilePath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import { withinPath } from "../../background-runtime/host/file-security";
import { agentResourceReferences } from "../../shared/agents/resource-references";
import { normalizeAgentKnowledgeAccess } from "../../shared/agents/knowledge-access";
import { isAgentId } from "../../shared/agents/identity";
import {
  AGENT_COPY_TOOL,
  type AgentCopyResult,
} from "../../shared/runtime/agent-copies";
import type { JsonValue } from "../../shared/runtime/tools";
import {
  assertArguments,
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Saved Agent identity, private tree and final repository acceptance are owned by this durable task. */
export class AgentCopies {
  private lanes = new FileOperationLanes();
  constructor(
    private root: string,
    private agents: AgentRepository,
    private assets: AgentPrivateAssets
  ) {}
  private async execute(
    value: unknown,
    context: ToolCallContext
  ): Promise<JsonValue> {
    assertArguments(value);
    if (
      Object.keys(value).some((k) => !["id", "expectedRevision"].includes(k)) ||
      !isAgentId(value.id) ||
      !Number.isSafeInteger(value.expectedRevision) ||
      (value.expectedRevision as number) < 1
    )
      throw new ToolRuntimeError(
        "AGENT_COPY_INVALID",
        "请选择当前保存版本的智能体后再复制"
      );
    const sourceId = value.id,
      expectedRevision = value.expectedRevision;
    return this.lanes.run(
      [applicationPath(this.root, "agent-manager/agents")],
      context.signal,
      async () => {
        const id = "agent-" + randomUUID();
        let directory: string | undefined;
        let saved: AgentCopyResult | undefined;
        try {
          const current = await this.agents.get(sourceId);
          if (!current || current.repositoryRevision !== expectedRevision)
            throw new ToolRuntimeError(
              "AGENT_REVISION_CONFLICT",
              "智能体已更新，请重新加载后复制"
            );
          if (Buffer.byteLength(JSON.stringify(current)) > 8 * 1024 * 1024)
            throw new ToolRuntimeError(
              "AGENT_COPY_INVALID",
              "智能体配置需在 8 MiB 以内"
            );
          const agent = plain(current);
          const original = agent as unknown as Record<string, unknown>;
          for (const key of [
            "repositoryRevision",
            "presetOrigin",
            "assetCollection",
            "assetLibraries",
            "shortId",
            "assetImageAccess",
            "lastUsedAt",
            "knowledgeBaseConfig",
            "knowledgeConfig",
            "knowledgeSettings",
          ])
            delete original[key];
          agent.id = id;
          for (const asset of agent.assets ?? []) asset.entryId = randomUUID();
          agent.createdAt = new Date().toISOString();
          agent.knowledgeAccess = normalizeAgentKnowledgeAccess(
            agent.knowledgeAccess
          );
          const base = agent.displayName || agent.name;
          const names = new Set(
            (await this.agents.list()).agents.map(
              (a) => a.displayName || a.name
            )
          );
          agent.displayName = base + " 副本";
          for (let index = 1; names.has(agent.displayName); index++)
            agent.displayName = base + " 副本 (" + index + ")";
          const sourceRoot = applicationPath(
            this.root,
            "agent-manager/agents/" + sourceId
          );
          const layout = await inspectAssetLayout(sourceRoot, context.signal);
          await this.assets.relinkAvatar(
            current,
            agent,
            context.signal,
            layout
          );
          for (const ref of agentResourceReferences(agent)) {
            let relative: string | undefined;
            for (const prefix of [
              "appdata://agent-manager/agents/" + sourceId + "/",
              "appdata://llm-chat/agents/" + sourceId + "/",
            ])
              if (ref.value.startsWith(prefix)) {
                relative = relativeApplicationPath(
                  ref.value.slice(prefix.length)
                );
                break;
              }
            if (
              relative === undefined &&
              (path.isAbsolute(ref.value) || ref.value.startsWith("file:"))
            ) {
              const absolute = absoluteFilePath(ref.value);
              if (withinPath(absolute, sourceRoot) && absolute !== sourceRoot)
                relative = relativeApplicationPath(
                  path.relative(sourceRoot, absolute).split(path.sep).join("/")
                );
            }
            if (relative !== undefined) {
              const destination = layout.destination(relative);
              ref.set(
                ref.avatar
                  ? "appdata://agent-manager/agents/" + id + "/" + destination
                  : destination
              );
            } else if (ref.value.startsWith("assets/")) {
              ref.set(layout.destination(ref.value));
            }
          }
          validateAgentDocument(agent, id);
          context.signal.throwIfAborted();
          context.reportProgress("正在复制智能体资源", 0.1);
          directory = await this.assets.copyPrivateDirectory(
            sourceId,
            id,
            context,
            layout.flatten
          );
          context.signal.throwIfAborted();
          const latest = await this.agents.get(sourceId);
          if (latest?.repositoryRevision !== expectedRevision)
            throw new ToolRuntimeError(
              "AGENT_REVISION_CONFLICT",
              "复制期间原智能体已更新，请重新加载后重试"
            );
          const receipt = await this.agents.save({
            operationId: randomUUID(),
            expectedRevision: null,
            agent,
          });
          saved = {
            id,
            sourceId,
            revision: receipt.revision,
            name: agent.name,
            displayName: agent.displayName,
            directory,
          };
          context.reportProgress("智能体已复制", 1, { ...saved });
          context.signal.throwIfAborted();
          return { ...saved };
        } catch (error) {
          if (error instanceof ToolRecoveryError)
            throw new ToolRecoveryError(error.code, error.message, {
              sourceId,
              id,
              ...(directory ? { directory } : {}),
              recovery: error.details ?? null,
            });
          if (directory)
            throw new ToolRecoveryError(
              "AGENT_COPY_RETAINED",
              saved
                ? "智能体已保存，请查看复制结果"
                : "复制目录已保留，请查看任务详情后继续处理",
              {
                sourceId,
                id,
                directory,
                ...(saved ? { saved: { ...saved } } : {}),
                reason: error instanceof Error ? error.message : String(error),
              }
            );
          if (error instanceof AgentRepositoryError)
            throw new ToolRuntimeError(error.code, error.message);
          throw error;
        }
      }
    );
  }
  tool(): ToolService {
    return {
      id: AGENT_COPY_TOOL,
      name: "智能体复制",
      methods: [
        {
          timeoutPolicy: "domain" as const,
          completionBound: true,
          summarizeRequest: () => null,
          metadata: {
            name: "copy",
            displayName: "复制智能体",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: (args, context) => this.execute(args, context),
        },
      ],
    };
  }
}
