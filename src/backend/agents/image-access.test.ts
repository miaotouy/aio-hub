// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { DEFAULT_AGENT_KNOWLEDGE_ACCESS } from "../../shared/agents/knowledge-access";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ToolCallContext } from "../tools/types";
import { createAgentImageAccess } from "./image-access";

const ref = "agent-asset://source01/faces/开心";
const asset: AgentAsset = {
  id: "开心",
  entryId: "portrait",
  group: "faces",
  path: "assets/happy.png",
  filename: "happy.png",
  type: "image",
};

function fixture() {
  const record: ChatAgent = {
    id: "library",
    name: "小雪",
    shortId: "source01",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-22",
    assetGroups: [{ id: "faces", displayName: "表情" }],
    assets: [asset],
  };
  const viewer: ChatAgent = {
    ...record,
    id: "viewer",
    shortId: "viewer01",
    assetLibraries: [{ agentId: record.id, groupIds: ["faces"] }],
  };
  const agents = new Map([
    [viewer.id, viewer],
    [record.id, record],
  ]);
  const readImage = vi.fn(async (id: string) => ({
    bytes: Buffer.from(id),
    mimeType: "image/png",
    extension: "png",
  }));
  const images = createAgentImageAccess(async (id) => agents.get(id), {
    readImage,
  });
  const context: ToolCallContext = {
    agent: {
      id: viewer.id,
      revision: 1,
      knowledgeAccess: DEFAULT_AGENT_KNOWLEDGE_ACCESS,
    },
    chatSessionId: "session",
    taskId: "task",
    signal: new AbortController().signal,
    settings: {},
    reportProgress: vi.fn(),
    requestApproval: vi.fn(),
  };
  return { agents, viewer, record, readImage, images, context };
}

it("reads and previews the authorized owner's bytes for the same handle", async () => {
  const { viewer, agents, record, readImage, images, context } = fixture();
  expect(await images.readForInspection(ref, context)).toMatchObject({
    library: { name: "小雪", shortId: "source01" },
    image: {
      id: "agent-asset-entry://library/portrait",
      b64: "data:image/png;base64,bGlicmFyeQ==",
    },
  });
  expect(await images.readPreview(ref, context)).toMatchObject({
    bytes: Buffer.from("library"),
  });
  expect(
    await images.read("agent-asset://self/faces/开心", context)
  ).toMatchObject({ id: "agent-asset-entry://viewer/portrait" });
  agents.set(viewer.id, {
    ...viewer,
    assetLibraries: [{ agentId: record.id, groupIds: [] }],
  });
  await expect(images.read(ref, context)).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
  await expect(images.readPreview(ref, context)).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
  expect(readImage.mock.calls.map(([id]) => id)).toEqual([
    "library",
    "library",
    "viewer",
  ]);
});

it.each(["revoke", "move", "replace", "remove own image"] as const)(
  "rechecks a %s between reading bytes and sending a request",
  async (change) => {
    const { viewer, record, agents, images, context } = fixture();
    const source =
      change === "remove own image" ? "agent-asset://self/faces/开心" : ref;
    await images.read(source, context, "reference_images[1]");
    const guard = images.guard(context);
    const profile = { id: "primary" } as LlmProfile;
    await guard(profile, "model");
    const fallback = { ...profile, id: "fallback" };
    await guard(fallback, "other");
    if (change === "remove own image")
      agents.set(viewer.id, { ...viewer, assets: [] });
    if (change === "revoke")
      agents.set(viewer.id, { ...viewer, assetLibraries: [] });
    if (change === "move")
      agents.set(record.id, {
        ...record,
        assets: [{ ...asset, group: undefined }],
      });
    if (change === "replace")
      agents.set(record.id, {
        ...record,
        assets: [{ ...asset, entryId: "replacement" }],
      });
    await expect(guard(fallback, "other")).rejects.toMatchObject({
      code: "AGENT_IMAGE_ACCESS_DENIED",
      message: expect.stringContaining("reference_images[1]"),
    });
  }
);
