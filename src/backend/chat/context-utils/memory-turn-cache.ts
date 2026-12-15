// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { isUserIntentNode } from "../../../shared/chat/user-intent";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { PendingInputData } from "../../../shared/chat/context";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import { compressionSourceVersion } from "../execution/summary-material";

function buildIdentity(context: PipelineContext) {
  const { sharedData, agentConfig: agent } = context;
  const path = sharedData.get("pathToUserNode") as
    ChatMessageNode[] | undefined;
  if (!path?.length || !context.detail.id) return;
  const target = path[path.length - 1];
  const preview = sharedData.get("isPreviewMode") === true;
  const pending = sharedData.get("pendingInput") as
    PendingInputData | undefined;
  const draft =
    pending?.text ||
    pending?.attachments?.length ||
    pending?.virtualAttachments?.length
      ? pending
      : undefined;
  // Opening a reply includes its new text in the preview. Its retrieval ran
  // on the parent path; keep the reply ID to distinguish sibling generations.
  const input =
    preview && !draft && target.role === "assistant" ? path.slice(0, -1) : path;
  const hash = createHash("sha256").update(
    JSON.stringify([
      context.detail.id,
      agent.id,
      agent.repositoryRevision,
      agent.profileId,
      agent.modelId,
      draft,
    ])
  );
  // The branch up to the last real user input owns the recall. Sibling replies
  // and appended tool receipts share it; edits and admitted interjections do not.
  const reply = sharedData.get("requestAssistantNodeId");
  let turnEnd = input.length - 1;
  while (turnEnd >= 0 && !isUserIntentNode(input[turnEnd])) turnEnd--;
  let turnKey: string | undefined;
  for (const [index, node] of input.entries()) {
    hash.update(node.id).update(compressionSourceVersion(node));
    if (index === turnEnd && !draft && (preview || typeof reply === "string"))
      turnKey = hash.copy().digest("hex");
  }
  const prefix = hash.digest("hex");
  return {
    preview,
    turnKey,
    turnUserId: turnKey ? input[turnEnd].id : undefined,
    prefix,
    targetId: target.id,
    reply,
  };
}

// Recall and VCP run on the same assembly. Hash the unmodified node path once.
const identities = new WeakMap<
  PipelineContext,
  ReturnType<typeof buildIdentity>
>();
function memoryTurnIdentity(context: PipelineContext) {
  if (!identities.has(context)) identities.set(context, buildIdentity(context));
  return identities.get(context);
}

/** Each memory source keeps its own payload. Only formal requests can seed a turn. */
export class MemoryTurnCache<T> {
  private previews = new Map<string, T>();
  private turns = new Map<string, T>();

  private rememberIn(cache: Map<string, T>, key: string, value: T) {
    cache.delete(key);
    cache.set(key, value);
    // Results can include Base64Memo images; bound previews separately from turns.
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
  }

  /** Keep the active loop alive even if other sessions evict its history entry. */
  createScope() {
    let active: T | undefined;
    let activeTurn: string | undefined;
    return (context: PipelineContext) => {
      const identity = memoryTurnIdentity(context);
      const turnKey = identity?.turnKey;
      if (!context.toolFollowup || activeTurn !== turnKey) active = undefined;
      activeTurn = turnKey;
      const exact = identity?.preview
        ? this.previews.get(identity.prefix + identity.targetId)
        : undefined;
      return {
        turnUserId: identity?.turnUserId,
        previous:
          active ?? exact ?? (turnKey ? this.turns.get(turnKey) : undefined),
        remember: (value: T) => {
          active = value;
          if (!identity) return;
          if (!identity.preview && turnKey)
            this.rememberIn(this.turns, turnKey, value);
          for (const id of [identity.targetId, identity.reply])
            if (typeof id === "string")
              this.rememberIn(this.previews, identity.prefix + id, value);
        },
      };
    };
  }
}
