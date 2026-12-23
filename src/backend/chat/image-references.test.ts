// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import { textMessageParts } from "../../shared/chat/content";
import type { LocalMediaReference } from "../../types/local-media";
import { collectMediaReferenceIds } from "./image-references";
import { createSessionLoader } from "./pipeline/processors/session-loader";

function image(id: string): LocalMediaReference {
  return {
    id,
    name: `${id}.png`,
    type: "image",
    mimeType: "image/png",
    size: 20,
    path: `${id}.png`,
    assetPath: `${id}.png`,
    agentImageResult: "receipt",
  };
}

it("grants readable media from the selected branch through merged messages", async () => {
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
      localMedia: [image("shared"), image("sibling-only")],
    },
    chosen: {
      id: "chosen",
      parentId: "root",
      role: "tool",
      content: textMessageParts("asset_id: text-only"),
      status: "complete",
      childrenIds: [],
      localMedia: [
        image("shared"),
        image("chosen-only"),
        { ...image("viewed"), agentImageResult: "inspect" },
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
  expect(collectMediaReferenceIds(merged)).toEqual([
    "shared",
    "chosen-only",
    "viewed",
  ]);
});
