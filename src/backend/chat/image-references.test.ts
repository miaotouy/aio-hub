// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import type { Asset } from "../../types/asset-management";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import { textMessageParts } from "../../shared/chat/content";
import type { LocalMediaReference } from "../../types/local-media";
import { collectMediaReferenceIds } from "./image-references";
import { createSessionLoader } from "./pipeline/processors/session-loader";

it("labels only the animated attachment in old messages and pending input even with a JPG name", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-animation-"));
  const assets = new AssetRuntime(root, {
    emit() {},
    inspectMedia: async () => ({ metadata: {} }),
    trashItem: (file) => fs.unlink(file),
  });
  const add = (bytesBase64: string) =>
    assets.run("import_asset_from_bytes", {
      originalName: "emoji.jpg",
      bytesBase64,
    }) as Promise<Asset>;
  try {
    const still = await add(
      "R0lGODdhAQABAIEAAAAAgAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw=="
    );
    const moving = await add(
      "R0lGODlhAQABAIEAAAAAgAAAAAAAAAAAACH5BAAKAAAALAAAAAABAAEAAAgEAAEEBAAh+QQACgAAACwAAAAAAQABAIH//wAAAAAAAAAAAAAIBAABBAQAOw=="
    );
    const context = {
      detail: {
        activeLeafId: "user",
        nodes: {
          root: { id: "root", parentId: null },
          user: {
            id: "user",
            parentId: "root",
            role: "user",
            content: [],
            status: "complete",
            childrenIds: [],
            attachments: [still, { ...moving, metadata: undefined }],
          },
        },
      },
      sharedData: new Map([["pendingInput", { attachments: [still, moving] }]]),
      settings: { transcription: { enabled: false } },
      capabilities: { vision: true },
      logs: [],
    } as unknown as PipelineContext;
    await createSessionLoader({
      logger: console,
      getAssetById: (assetId) =>
        assets.run("get_asset_by_id", { assetId }) as Promise<Asset>,
    }).execute(context);
    expect(context.messages).toHaveLength(2);
    for (const message of context.messages) {
      expect(message.content).toContain(
        `附件 1 · emoji.jpg · asset_id: ${still.id}\n附件 2 · emoji.jpg · 动图 · asset_id: ${moving.id}`
      );
    }
  } finally {
    await assets.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
});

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
