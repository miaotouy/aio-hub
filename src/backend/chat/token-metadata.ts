// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../shared/chat/content";
import type { BackendServices } from "../services";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import type {
  ChatTokenMetadataCommand,
  ChatTokenMetadataResult,
} from "../../shared/runtime/chat-tokens";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { ChatContextConfiguration } from "./context-configuration";
import { ChatContextError } from "./context-command";
import { createContextAttachments } from "./context-attachments";
import { prepareTokenInput } from "./context-utils/token-input-runtime";
import {
  fromAsset,
  fromLocalMedia,
} from "../../shared/chat/pipeline-attachment";
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createModuleLogger } from "../logging";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
const logger = createModuleLogger("backend/chat/token-metadata");
/** Historical content already passed through the send pipeline; keep its text verbatim. */
export async function updateSessionTokenMetadata(
  command: ChatTokenMetadataCommand,
  backend: BackendServices,
  resources: BackgroundContextServices,
  llm: Pick<LlmConfiguration, "load">,
  configuration: ChatContextConfiguration,
  signal: AbortSignal
): Promise<ChatTokenMetadataResult> {
  const owner = new AsyncOperationOwner(signal);
  try {
    return await updateOwnedSessionTokenMetadata(
      command,
      backend,
      resources,
      llm,
      configuration,
      owner
    );
  } finally {
    await owner.dispose();
  }
}
async function updateOwnedSessionTokenMetadata(
  command: ChatTokenMetadataCommand,
  backend: BackendServices,
  resources: BackgroundContextServices,
  llm: Pick<LlmConfiguration, "load">,
  configuration: ChatContextConfiguration,
  owner: AsyncOperationOwner
): Promise<ChatTokenMetadataResult> {
  const signal = owner.signal;
  const run = <T>(operation: () => T | Promise<T>) => owner.observe(operation);
  const session = await run(() => backend.sessions.get(command.sessionId));
  if (!session)
    throw new ChatContextError(
      "SESSION_NOT_FOUND",
      "会话已删除，请重新选择会话"
    );
  if (session.index.repositoryRevision !== command.expectedSessionRevision)
    throw new ChatContextError(
      "SESSION_REVISION_CONFLICT",
      "会话已更新，请重新加载后再统计 Token"
    );
  if (
    (
      await run(() =>
        backend.sessions.generations.list(command.sessionId, true)
      )
    ).length
  )
    throw new ChatContextError(
      "SESSION_GENERATING",
      "会话正在生成，请完成后再统计 Token"
    );
  const { index, detail } = session;
  const target =
    command.nodeId &&
    Object.prototype.hasOwnProperty.call(detail.nodes, command.nodeId)
      ? detail.nodes[command.nodeId]
      : undefined;
  if (command.nodeId && !target)
    throw new ChatContextError("NODE_NOT_FOUND", "消息已删除，请重新选择消息");
  const nodes = target
    ? [target]
    : Object.values(detail.nodes).filter(
        (node) => node.metadata?.contentTokens === undefined
      );
  const reads = [
    configuration.load(signal),
    run(() => llm.load()),
    index.displayAgentId
      ? run(() => backend.agents.get(index.displayAgentId!))
      : undefined,
  ] as const;
  const [{ settings }, saved, agent] = await Promise.all(reads).catch(
    async (error) => {
      await Promise.allSettled(reads);
      throw error;
    }
  );
  const profiles = stripLlmSecrets(saved.profiles);
  const scopes: Awaited<
    ReturnType<BackgroundContextServices["createScope"]>
  >[] = [];
  const contexts = new Map<
    string,
    {
      scope: (typeof scopes)[number];
      attachments: ReturnType<typeof createContextAttachments>;
    }
  >();
  // The same active-path model fallback serves all user nodes in this saved snapshot.
  let fallback: ChatMessageNode["metadata"];
  let current: string | null = detail.activeLeafId;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const node: ChatMessageNode | undefined = detail.nodes[current];
    if (node?.role === "assistant" && node.metadata?.modelId) {
      fallback = node.metadata;
      break;
    }
    current = node?.parentId ?? null;
  }
  fallback ??= Object.values(detail.nodes).find(
    (node) => node.role === "assistant" && node.metadata?.modelId
  )?.metadata;
  const counts: Record<string, number> = Object.create(null);
  try {
    for (const node of nodes) {
      signal.throwIfAborted();
      if (
        !["user", "assistant"].includes(node.role) ||
        (!getMessageText(node) &&
          !node.attachments?.length &&
          !node.virtualAttachments?.length &&
          !node.localMedia?.length)
      )
        continue;
      try {
        const binding =
          node.role === "assistant" && node.metadata?.modelId
            ? node.metadata
            : fallback;
        const modelId = binding?.modelId ?? agent?.modelId;
        const profileId =
          binding?.profileId ??
          (agent?.modelId === modelId ? agent?.profileId : undefined);
        const profile = profileId
          ? profiles.find((p) => p.id === profileId)
          : profiles.find((p) => p.models.some((m) => m.id === modelId));
        const model = profile?.models.find((m) => m.id === modelId);
        if (!profile || !model)
          throw new ContextDependencyError(
            "统计使用的模型或渠道已变化，请重新选择模型"
          );
        let context = contexts.get(profile.id);
        if (!context) {
          const scope = await resources.createScope({
            models: profile.models,
            signal,
            slicing: settings.requestSettings.longImageSlicing,
            statistics: true,
            logger,
          });
          scopes.push(scope);
          context = {
            scope,
            attachments: createContextAttachments(
              scope,
              settings,
              profiles,
              logger
            ),
          };
          contexts.set(profile.id, context);
        }
        const { scope, attachments } = context;
        const assets = await Promise.all(
          (node.attachments ?? []).map(async (asset) => {
            // Persisted inline assets have no library entry; ordinary assets resolve their current identity.
            const current = asset.inlineData
              ? asset
              : await run(() => attachments.getAssetById(asset.id));
            if (!current)
              throw new ContextDependencyError(
                "附件已删除，请检查资产库后重试"
              );
            return current;
          })
        );
        const prepared =
          node.role === "user"
            ? await run(() =>
                prepareTokenInput(
                  {
                    text: getMessageText(node),
                    assets,
                    modelId: model.id,
                    profileId: profile.id,
                    hasVision: model.capabilities?.vision === true,
                    virtualAttachments: node.virtualAttachments,
                  },
                  attachments
                )
              )
            : {
                combinedText: getMessageText(node),
                mediaAttachments: assets.map(fromAsset),
              };
        prepared.mediaAttachments.push(
          ...(node.localMedia ?? []).map(fromLocalMedia)
        );
        const maxImageDimension = resolveEffectiveImageMaxDimension(
          model.capabilities,
          agent?.parameters?.imageCompression
        );
        const result = await run(() =>
          scope.tokens.calculateMessageTokens(
            prepared.combinedText,
            model.id,
            prepared.mediaAttachments,
            maxImageDimension === undefined ? undefined : { maxImageDimension }
          )
        );
        counts[node.id] = result.count;
      } catch (error) {
        signal.throwIfAborted();
        if (command.nodeId) throw error;
        logger.warn("消息 Token 元数据暂未补齐", {
          sessionId: index.id,
          nodeId: node.id,
          error,
        });
      }
    }
    signal.throwIfAborted();
    const updatedNodeIds = Object.keys(counts);
    if (!updatedNodeIds.length) return { updatedNodeIds, snapshot: session };
    // The repository rechecks revision, cancellation and generation ownership atomically.
    const snapshot = await backend.sessions.applyTokenMetadata(
      {
        id: index.id,
        expectedRevision: command.expectedSessionRevision,
        operationId: command.requestId,
        counts,
      },
      signal
    );
    return { updatedNodeIds, snapshot };
  } finally {
    await Promise.allSettled(scopes.map((scope) => scope.dispose()));
  }
}
