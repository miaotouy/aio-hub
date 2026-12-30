// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { effectScope } from "vue";
import type { ChatSessionDetail } from "@/shared/chat/session";
import {
  useMessageResources,
  workspaceDestination,
} from "./useMessageResources";

const viewer = vi.hoisted(() => ({ show: vi.fn(), hide: vi.fn() }));
const copy = vi.hoisted(() => ({
  workspaceFile: vi.fn(),
  writePreviewImage: vi.fn(),
}));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => viewer,
}));
vi.mock("@/services/backend-sessions-client", () => ({
  backendSessionsClient: { workspaceFile: copy.workspaceFile },
}));
vi.mock("@/platform/native/clipboard", () => ({
  writePreviewImage: copy.writePreviewImage,
}));
vi.mock("@/platform/modules/assets", () => ({
  toLocalAssetUrl: (path: string) => `asset:${path}`,
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetById: async (id: string) => ({
      id,
      name: id,
      path: `images/${id}.png`,
    }),
    getAssetBasePath: async () => "/library",
  },
}));

it("resolves attachments from the reply or selected export branches and their ancestors", async () => {
  const sessionDetail = {
    id: "session",
    activeLeafId: "other",
    nodes: {
      input: {
        id: "input",
        attachments: [{ id: "original", path: "images/original.png" }],
      },
      tool: {
        id: "tool",
        metadata: { previewAssets: [{ id: "map", path: "images/map.png" }] },
        parentId: "input",
        localMedia: [{ id: "drawing", assetPath: "images/drawing.png" }],
      },
      reply: {
        id: "reply",
        parentId: "tool",
        metadata: { previewAssets: [{ id: "card", path: "images/card.png" }] },
      },
      other: {
        id: "other",
        parentId: "input",
        attachments: [{ id: "private", path: "images/private.png" }],
      },
      sibling: {
        id: "sibling",
        parentId: "input",
        attachments: [{ id: "cover", path: "images/cover.png" }],
      },
    },
  } as unknown as ChatSessionDetail;
  const scope = effectScope();
  const { resources, collectingId } = scope.run(() =>
    useMessageResources({ message: sessionDetail.nodes.reply, sessionDetail })
  )!;
  try {
    for (const id of ["original", "drawing", "card", "map"])
      expect(await resources.mediaUrl(`【file::${id}】`)).toBe(
        `asset:/library/images/${id}.png`
      );
    await expect(resources.mediaUrl("【file::private】")).rejects.toThrow();
    await resources.open("【file::drawing】");
    viewer.show.mock.lastCall![2].toolbar.collectImage();
    expect(collectingId.value).toBe("drawing");

    const selection = scope.run(() =>
      useMessageResources({
        message: [sessionDetail.nodes.sibling, sessionDetail.nodes.reply],
        sessionDetail,
      })
    )!;
    expect(await selection.resources.mediaUrl("【file::cover】")).toBe(
      "asset:/library/images/cover.png"
    );
    expect(await selection.resources.mediaUrl("【file::map】")).toBe(
      "asset:/library/images/map.png"
    );
    await expect(
      selection.resources.mediaUrl("【file::private】")
    ).rejects.toThrow();
  } finally {
    scope.stop();
  }
});

it("recovers the same local filename from original and host-converted links", () => {
  const path = "C:/demo/画 稿#1.svg";
  for (const source of [
    "file:///C:/demo/画%20稿%231.svg",
    `https://asset.localhost/${encodeURIComponent(path)}`,
    `asset://local/${encodeURIComponent(path)}?token=fixture`,
  ])
    expect(workspaceDestination(source)).toBe(path);
  expect(workspaceDestination("file:///home/demo/a.png")).toBe(
    "/home/demo/a.png"
  );
  expect(() => workspaceDestination("workspace:%2e%2e/outside.txt")).toThrow();
});

it("copies the original workspace file when the preview toolbar is used", async () => {
  const path = "C:/workspace/delivery.webp";
  copy.workspaceFile.mockResolvedValue({ path, size: 500 });
  const sessionDetail = {
    id: "session",
    nodes: { reply: { id: "reply" } },
  } as unknown as ChatSessionDetail;
  const scope = effectScope();
  const { resources } = scope.run(() =>
    useMessageResources({ message: sessionDetail.nodes.reply, sessionDetail })
  )!;
  try {
    await resources.open("workspace:delivery.webp");
    await viewer.show.mock.lastCall![2].toolbar.copyImage();
    expect(copy.writePreviewImage).toHaveBeenCalledWith(path);
  } finally {
    scope.stop();
  }
});
