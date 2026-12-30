// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart } from "@aiohub/llm-core";
import type { ChatMessageNode } from "./types/message";
import type { Asset } from "../../types/asset-management";
import type { NativeArgumentEdit } from "./native-tool-history";

/** Reading selection is deliberately absent: it belongs to each window. */
export type SessionTreeMutation =
  | {
      kind: "edit";
      nodeId: string;
      content: string | MessagePart[];
      attachments?: Asset[];
      virtualAttachments?: ChatMessageNode["virtualAttachments"];
      nativeArgumentEdits?: NativeArgumentEdit[];
      sessionMentions?: import("./session-mentions").SessionMentions;
    }
  | { kind: "update"; nodeId: string; updates: Partial<ChatMessageNode> }
  | { kind: "delete" | "toggle"; nodeId: string }
  | {
      kind: "branch";
      nodeId: string;
      userIdentity?: Pick<
        NonNullable<ChatMessageNode["metadata"]>,
        "userProfileId" | "userProfileName" | "userProfileIcon"
      >;
    }
  | {
      kind: "branchFromEdit";
      nodeId: string;
      content: string | MessagePart[];
      attachments?: Asset[];
      nodeData?: Partial<ChatMessageNode>;
      nativeArgumentEdits?: NativeArgumentEdit[];
      sessionMentions?: import("./session-mentions").SessionMentions;
    }
  | { kind: "graft" | "move"; nodeId: string; parentId: string }
  | { kind: "translation"; nodeId: string; translation: unknown }
  | { kind: "undo" | "redo" | "clearHistory" }
  | { kind: "jump"; historyIndex: number };

export class SessionTreeError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export function treeFail(
  message: string,
  code = "INVALID_SESSION_TREE_COMMAND"
): never {
  throw new SessionTreeError(code, message);
}
