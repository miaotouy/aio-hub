// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentAsset, AgentEditData } from "@/shared/agents/types";
import { convertAgentAssetToUrl } from "../utils/agentAssetUtils";
import { createAgentAssetDraft } from "./agentAssetDraft";

const mocks = vi.hoisted(() => ({
  importAsset: vi.fn(),
  inspectSource: vi.fn(),
  version: vi.fn(),
  recycle: vi.fn(),
  getAgent: vi.fn(),
  createUrl: vi.fn(),
  revokeUrl: vi.fn(),
}));
vi.mock("./agentPrivateAssetClient", () => ({
  importAgentPrivateAsset: mocks.importAsset,
  inspectAgentAssetSource: mocks.inspectSource,
  getAgentPrivateAssetVersion: mocks.version,
  recycleAgentPrivateAssets: mocks.recycle,
}));
vi.mock("@/services/backend-agents-client", () => ({
  backendAgentsClient: { get: mocks.getAgent },
}));
vi.mock("@/platform/native/core", () => ({
  convertFileSrc: (path: string) => `asset-test://${path}`,
}));

const input = (name: string) =>
  new File(["image"], name, { type: "image/png" });
const edit = (data: Partial<AgentEditData>) =>
  ({ name: "One", ...data }) as AgentEditData;
const oldAsset = (name: string, path = `assets/${name}.png`): AgentAsset => ({
  id: name,
  filename: `${name}.png`,
  path,
  type: "image",
});
const imported = (name: string) => ({
  filename: `${name}.png`,
  path: `assets/${name}.png`,
  mimeType: "image/png",
  size: 5,
  version: `published-${name}`,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createUrl.mockReturnValue("blob:draft-preview");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = mocks.createUrl;
      static revokeObjectURL = mocks.revokeUrl;
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

it("keeps a pending file and preview across removal, undo and prepare", async () => {
  const draft = createAgentAssetDraft("one");
  const file = input("picture.png");
  const staged = await draft.stage("picture.png", file, "default", [
    oldAsset("picture"),
  ]);
  expect(staged.id).toBe("picture-1");
  expect(staged.entryId).toBeTruthy();
  expect(staged.path).toMatch(/^agent-asset-draft:/);
  expect(draft.preview(staged.path)).toBe("blob:draft-preview");
  expect(convertAgentAssetToUrl("preview-agent", staged.path)).toBe(
    "blob:draft-preview"
  );

  await draft.markRemoval(staged);
  await draft.prepare(edit({ assets: [] }));
  expect(mocks.version).not.toHaveBeenCalled();
  expect(mocks.importAsset).not.toHaveBeenCalled();

  const thumbnailPath = "assets/.thumbnails/picture-1.jpg";
  mocks.importAsset.mockResolvedValue({
    ...imported("picture-1"),
    thumbnailPath,
  });
  const data = edit({
    displayName: undefined,
    visualGuideline: undefined,
    assets: [{ ...staged, description: "new caption", group: "scenes" }],
    icon: staged.path,
    avatarHistory: [staged.path],
  });
  const prepared = await draft.prepare(data);
  expect(mocks.importAsset).toHaveBeenCalledWith(
    "one",
    "picture.png",
    file,
    "picture-1",
    undefined
  );
  const path = "assets/picture-1.png";
  expect(prepared.assets).toEqual([
    {
      ...staged,
      path,
      thumbnailPath,
      description: "new caption",
      group: "scenes",
    },
  ]);
  expect(prepared.icon).toBe(path);
  expect(prepared.avatarHistory).toEqual([path]);
  expect(Object.hasOwn(prepared, "displayName")).toBe(true);
  expect(Object.hasOwn(prepared, "visualGuideline")).toBe(true);
  expect(data.assets?.[0].path).toBe(staged.path);
  expect(draft.preview(staged.path)).toBe("blob:draft-preview");

  draft.dispose();
  expect(mocks.revokeUrl).toHaveBeenCalledWith("blob:draft-preview");
  expect(draft.preview(staged.path)).toBeUndefined();
  expect(convertAgentAssetToUrl("one", staged.path)).toBeNull();
});

it("reuses publications after a partial prepare failure and recycles abandoned results after save", async () => {
  const draft = createAgentAssetDraft("one");
  const first = await draft.stage(
    "first.png",
    input("first.png"),
    "default",
    []
  );
  mocks.inspectSource.mockResolvedValue({
    path: "C:/files/source.png",
    version: "selected-version",
    size: 5,
    mimeType: "image/png",
  });
  const second = await draft.stage(
    "second.png",
    "C:/files/source.png",
    "default",
    [first]
  );
  expect(draft.preview(second.path)).toBe("asset-test://C:/files/source.png");
  mocks.importAsset
    .mockResolvedValueOnce(imported("first"))
    .mockRejectedValueOnce(Error("请重新选择"))
    .mockResolvedValueOnce(imported("second"));

  const data = edit({ assets: [first, second] });
  await expect(draft.prepare(data)).rejects.toThrow("请重新选择");
  await draft.prepare(data);
  expect(mocks.importAsset.mock.calls.map((args) => args[1])).toEqual([
    "first.png",
    "second.png",
    "second.png",
  ]);
  expect(mocks.importAsset.mock.calls[2][4]).toBe("selected-version");

  const saved = await draft.prepare(edit({ assets: [second] }));
  mocks.recycle.mockResolvedValue({
    removed: ["assets/first.png"],
    failed: [],
  });
  await draft.finish(saved);
  expect(mocks.recycle).toHaveBeenCalledWith("one", [
    { path: "assets/first.png", version: "published-first" },
  ]);
  draft.dispose();
});

it("recycles only registered private paths absent from saved assets and avatar references", async () => {
  const draft = createAgentAssetDraft("one");
  const removed = {
    ...oldAsset("removed"),
    thumbnailPath: "assets/.thumbnails/removed.jpg",
  };
  mocks.version.mockImplementation(async (_id, path) => `at-removal:${path}`);
  await draft.markRemoval(removed);
  await draft.markRemoval(oldAsset("restored"));
  await draft.markRemoval(oldAsset("avatar"));
  await draft.markRemoval(oldAsset("history"));
  await draft.markRemoval(oldAsset("other-window"));
  await draft.markRemoval(
    oldAsset("bundled", "/agent-presets/demo/assets/bundled.png")
  );
  expect(mocks.version).toHaveBeenCalledTimes(6);
  const saved = edit({
    assets: [oldAsset("restored")],
    icon: "appdata://agent-manager/agents/one/assets/avatar.png?v=2",
    avatarHistory: [
      "appdata://llm-chat/agents/one/assets/history.png",
      removed.thumbnailPath,
    ],
  });
  mocks.getAgent.mockResolvedValue({ assets: [oldAsset("other-window")] });
  mocks.recycle.mockResolvedValue({
    removed: [],
    failed: [{ path: removed.path, message: "文件被占用" }],
  });
  await expect(draft.finish(saved)).rejects.toThrow(
    "assets/removed.png：文件被占用"
  );
  expect(mocks.recycle).toHaveBeenCalledWith("one", [
    { path: removed.path, version: `at-removal:${removed.path}` },
  ]);
  draft.dispose();
});
