// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import { textMessageParts } from "../../shared/chat/content";
import type { LocalMediaReference } from "../../types/local-media";
import { MEDIA_AGENT_TOOL_ID } from "../../shared/runtime/media-generation";
import { collectChatMediaScope, resultMedia } from "./image-references";
import { createSessionLoader } from "./pipeline/processors/session-loader";

function image(id: string, generatedByAgentId?: string): LocalMediaReference {
  return {
    id,
    generatedByAgentId,
    name: `${id}.png`,
    type: "image",
    mimeType: "image/png",
    size: 20,
    path: `${id}.png`,
    assetPath: `${id}.png`,
    agentImageResult: "receipt",
  };
}

it("uses the visible receipt's author even when another branch generated the same asset", async () => {
  const nodes: Record<string, ChatMessageNode> = {
    root: {
      id: "root",
      parentId: null,
      role: "system",
      content: [],
      status: "complete",
      childrenIds: ["chosen", "sibling"],
    },
    sibling: {
      id: "sibling",
      parentId: "root",
      role: "tool",
      content: [],
      status: "complete",
      childrenIds: [],
      localMedia: [image("shared", "alice")],
    },
    chosen: {
      id: "chosen",
      parentId: "root",
      role: "tool",
      content: textMessageParts("asset_id: text-only"),
      status: "complete",
      childrenIds: [],
      metadata: { agentId: "alice" },
      localMedia: [
        image("shared", "bob"),
        image("own", "alice"),
        image("legacy"),
        { ...image("viewed", "alice"), agentImageResult: "inspect" },
      ],
    },
  };
  const context = {
    detail: { nodes, activeLeafId: "chosen" },
    sharedData: new Map(),
    logs: [],
    settings: {},
    capabilities: { vision: true },
  } as unknown as PipelineContext;
  await createSessionLoader({ logger: console }).execute(context);
  const merged = [
    { role: "user" as const, content: "", _mergedSources: context.messages },
  ];
  expect(collectChatMediaScope(merged, nodes, "alice")).toEqual({
    referenceMediaAssetIds: ["shared", "own", "legacy", "viewed"],
    collectibleMediaAssetIds: ["own"],
  });
  expect(
    collectChatMediaScope(merged, nodes, "bob").collectibleMediaAssetIds
  ).toEqual(["shared"]);
});

it("rejects copied image receipts on foreign methods and failed calls", () => {
  const request = {
    toolId: MEDIA_AGENT_TOOL_ID,
    methodName: "generate_image",
    requestId: "1",
    toolName: "generate_image",
    rawBlock: "",
    args: {},
  };
  const result = {
    requestId: "1",
    toolName: "generate_image",
    status: "success" as const,
    durationMs: 1,
    result: "",
    localMedia: [image("copied", "alice")],
  };
  expect(
    resultMedia(result, { ...request, toolId: "other" })[0].generatedByAgentId
  ).toBeUndefined();
  expect(
    resultMedia({ ...result, status: "error" }, request)[0].generatedByAgentId
  ).toBeUndefined();
});
