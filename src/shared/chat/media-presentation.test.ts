// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { projectMessageMedia } from "./media-presentation";
import type { LocalMediaReference } from "../../types/local-media";

const local: LocalMediaReference = {
  id: "read",
  type: "image",
  name: "read.png",
  path: "C:/read.png",
  size: 1,
  mimeType: "image/png",
};

it("keeps file reads in process steps and projects library and VCP deliveries in their own galleries", () => {
  const image = { ...local, id: "generated", assetPath: "result.png" };
  const vcp = {
    ...local,
    id: "vcp",
    type: "audio" as const,
    vcpToolAttachment: true as const,
  };
  expect(projectMessageMedia({ role: "tool", localMedia: [local] })).toEqual({
    images: [],
    attachments: [],
    hasDeliverable: false,
  });
  expect(
    projectMessageMedia({ role: "tool", localMedia: [local, image, vcp] })
  ).toEqual({ images: [image], attachments: [vcp], hasDeliverable: true });
});

it("summarizes inspection in classic tool cards while preserving continuous and assistant result galleries", () => {
  const inspected = {
    ...local,
    assetPath: "read.png",
    agentImageResult: "inspect" as const,
  };
  const message = { role: "tool" as const, localMedia: [inspected] };
  expect(projectMessageMedia(message)).toEqual({
    images: [],
    attachments: [],
    hasDeliverable: true,
  });
  expect(projectMessageMedia(message, true).images).toEqual([inspected]);
  expect(projectMessageMedia({ ...message, role: "assistant" }).images).toEqual(
    [inspected]
  );
});
