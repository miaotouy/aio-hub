// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  bindMessageAssets,
  messageAssetPattern,
} from "../../shared/agents/asset-bindings";
import { loadAssetLibraries } from "../../shared/agents/asset-refs";
import { profileLibrary } from "../../shared/agents/library";
import type { MessageOrigin } from "../../services/background-tasks/types";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatMessageInput } from "../../shared/runtime/chat-generation";
import type { ChatPipelineScope } from "./pipeline-runtime";
import { executionNodes } from "./execution-nodes";
import { expandMentionText } from "./session-mentions";
import { fail } from "./document";
/** Preparation mutates an isolated draft. The journal publishes it with the task receipt atomically. */
export async function prepareMessageInput(
  session: SessionDocument,
  parentId: string,
  input: ChatMessageInput,
  pipeline: ChatPipelineScope,
  macroParentId = parentId,
  suppressTools?: "definitions" | "all",
  origin?: MessageOrigin
) {
  const model = pipeline.profile.models.find(
    (item) => item.id === pipeline.agent.modelId
  )!;
  const attachments = await Promise.all(
    (input.attachmentIds ?? []).map(async (id) => {
      const asset = await pipeline.getAssetById(id);
      pipeline.signal.throwIfAborted();
      if (!asset || asset.id !== id)
        fail(
          "CHAT_INPUT_ASSET_UNAVAILABLE",
          "附件已删除或尚未导入，请重新选择后发送"
        );
      if (asset.importStatus && asset.importStatus !== "complete")
        fail(
          "CHAT_INPUT_ASSET_UNAVAILABLE",
          asset.importStatus === "error"
            ? "附件导入失败，请重新选择后发送"
            : "附件仍在导入，请完成后再发送"
        );
      return structuredClone(asset);
    })
  );
  // Macro history is anchored to the submitted parent, independently of any window reading position.
  executionNodes.updateActiveLeaf(session, macroParentId);
  const content =
    input.enableMacroParsing === false
      ? input.text
      : await expandMentionText(input.text, input.sessionMentions, (masked) => pipeline.macros.processText(masked, {
          index: session,
          detail: session,
          input: masked,
          timestamp: Date.now(),
          modelId: model.id,
          modelName: model.name,
          profileId: pipeline.profile.id,
          profileName: pipeline.profile.name,
          suppressTools,
        }));
  pipeline.signal.throwIfAborted();
  const profile = origin?.kind === "agent" ? undefined : pipeline.userProfile;
  const user = executionNodes.createNode({
    role: "user",
    content,
    parentId,
    metadata: {
      ...(origin ? { origin } : {}),
      ...(input.sessionMentions && Object.keys(input.sessionMentions).length ? {sessionMentions:input.sessionMentions} : {}),
      ...(profile
        ? {
            userProfileId: profile.id,
            userProfileName: profile.name,
            userProfileDisplayName: profile.displayName || profile.name,
            ...(profile.icon ? { userProfileIcon: profile.icon } : {}),
          }
        : {}),
    },
  });
  const refs = profile && content.match(messageAssetPattern);
  if (profile && refs) {
    const viewer = await pipeline.getAssetOwner(profileLibrary(profile.id));
    if (viewer) {
      const external = await loadAssetLibraries(
        viewer,
        pipeline.getAssetOwner,
        refs
      );
      bindMessageAssets(user, viewer, undefined, external);
    }
  }
  if (attachments.length) user.attachments = attachments;
  if (input.virtualAttachments?.length)
    user.virtualAttachments = structuredClone(input.virtualAttachments);
  for (const id of session.nodes[session.rootNodeId].childrenIds) {
    const metadata = session.nodes[id]?.metadata;
    if (metadata?.isGreeting && metadata.greetingLive)
      metadata.greetingLive = false;
  }
  executionNodes.addNodeToSession(session, user);
  return user;
}
