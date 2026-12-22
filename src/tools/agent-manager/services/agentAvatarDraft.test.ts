// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reactive } from "vue";
import type { AgentEditData } from "@/shared/agents/types";
import { createAgentAvatarDraft } from "./agentAvatarDraft";

const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  lstat: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  trash: vi.fn(),
  list: vi.fn(),
  createUrl: vi.fn(),
  revokeUrl: vi.fn(),
  privatePath: vi.fn(),
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/Data" }));
vi.mock("@/platform", () => ({
  joinPath: async (...paths: string[]) => paths.join("/"),
  deleteToTrash: mocks.trash,
}));
vi.mock("@/platform/native/fs", () => ({
  stat: mocks.stat,
  lstat: mocks.lstat,
  readFile: mocks.readFile,
  writeFile: mocks.writeFile,
  mkdir: vi.fn(),
}));
vi.mock("@/services/backend-agents-client", () => ({
  backendAgentsClient: { list: mocks.list },
}));
vi.mock("./agentPrivateAssetClient", () => ({
  getAgentPrivateAssetPath: mocks.privatePath,
}));

const directory = "C:/Data/agent-manager/agents/one";
const oldPath = `${directory}/old.png`;
const oldRef = "appdata://llm-chat/agents/one/old.png";
const bytes = new Uint8Array([12, 34, 56]);
const picture = () => new Blob([bytes], { type: "image/png" });
const edit = (data: Partial<AgentEditData> = {}) =>
  reactive({
    name: "One",
    icon: "🌿",
    avatarHistory: [],
    ...data,
  } as AgentEditData);
const file = (mtime = 1) => ({
  isFile: true,
  isSymlink: false,
  size: bytes.length,
  mtime: new Date(mtime),
  birthtime: new Date(1),
  nlink: 1,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockResolvedValue({ agents: [{ id: "one" }], issues: [] });
  mocks.stat.mockResolvedValue(file());
  mocks.readFile.mockResolvedValue(bytes);
  mocks.lstat.mockImplementation(async (path) =>
    path === directory ? { isDirectory: true, isSymlink: false } : file()
  );
  mocks.privatePath.mockImplementation(
    async (_id, name) => `${directory}/${name}`
  );
  mocks.createUrl
    .mockReturnValueOnce("blob:upload")
    .mockReturnValueOnce("blob:paste");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = mocks.createUrl;
      static revokeObjectURL = mocks.revokeUrl;
    }
  );
});

afterEach(() => vi.unstubAllGlobals());

it("previews uploads and pastes through undo and redo, then writes only retained filenames once", async () => {
  const form = edit();
  const draft = createAgentAvatarDraft("one", form);
  const uploaded = await draft.stage("C:/Pictures/original.png", "png", form);
  Object.assign(form, { icon: uploaded, avatarHistory: [uploaded] });
  const pasted = await draft.stage(picture(), "png", form);
  Object.assign(form, { icon: pasted, avatarHistory: [pasted, uploaded] });
  expect(draft.preview(uploaded)).toBe("blob:upload");
  expect(draft.preview(pasted)).toBe("blob:paste");
  expect(mocks.writeFile).not.toHaveBeenCalled();

  Object.assign(form, { icon: "🌿", avatarHistory: [] });
  expect(draft.pending(form)).toEqual([]);
  await draft.prepare(form);
  expect(mocks.writeFile).not.toHaveBeenCalled();

  Object.assign(form, { icon: pasted, avatarHistory: [pasted, uploaded] });
  const upload = draft
    .pending(form)
    .find(({ name }) => name === "original.png")!;
  upload.revert();
  expect(form.avatarHistory).toEqual([pasted]);
  expect(draft.preview(pasted)).toBe("blob:paste");
  await draft.prepare(form);
  await draft.prepare(form);
  expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith(
    `${directory}/${pasted}`,
    bytes,
    { createNew: true }
  );
  expect(form.icon).toBe(pasted);
  draft.dispose();
  expect(mocks.revokeUrl.mock.calls).toEqual([["blob:upload"], ["blob:paste"]]);
});

it("restores the previous selection when the pending active addition is withdrawn", async () => {
  const form = edit({ icon: "old.png", avatarHistory: ["old.png"] });
  const draft = createAgentAvatarDraft("one", form);
  const name = await draft.stage(picture(), "png", form);
  Object.assign(form, { icon: name, avatarHistory: [name, "old.png"] });
  draft.pending(form)[0].revert();
  expect(form.icon).toBe("old.png");
  expect(form.avatarHistory).toEqual(["old.png"]);
  expect(draft.pending(form)).toEqual([]);
});

it("keeps the upload preview and identifies the source when it changes before saving", async () => {
  const form = edit();
  const draft = createAgentAvatarDraft("one", form);
  form.icon = await draft.stage("C:/Pictures/original.png", "png", form);
  form.avatarHistory = [form.icon];
  mocks.stat.mockResolvedValue(file(2));
  await expect(draft.prepare(form)).rejects.toThrow("original.png");
  expect(draft.preview(form.icon)).toBe("blob:upload");
  expect(mocks.writeFile).not.toHaveBeenCalled();
  draft.pending(form)[0].revert();
  await expect(draft.prepare(form)).resolves.toBeUndefined();
});

it("restores the original history record and recycles an unchanged owned avatar only after saving", async () => {
  const form = edit({ icon: "old.png", avatarHistory: [oldRef, "other.png"] });
  const draft = createAgentAvatarDraft("one", form);
  await draft.markRemoval(oldRef, form);
  Object.assign(form, { icon: "", avatarHistory: ["other.png"] });
  await draft.prepare(form);
  expect(mocks.trash).not.toHaveBeenCalled();
  const pending = draft.pending(form);
  expect(pending).toMatchObject([{ kind: "remove", name: "old.png" }]);
  pending[0].revert();
  expect(form.icon).toBe("old.png");
  expect(form.avatarHistory).toEqual([oldRef, "other.png"]);
  await draft.finish(form);
  expect(mocks.trash).not.toHaveBeenCalled();

  Object.assign(form, { icon: "", avatarHistory: ["other.png"] });
  await draft.finish(form);
  expect(mocks.trash).toHaveBeenCalledExactlyOnceWith(oldPath);
});

it.each([
  [
    "a remote role's historical appdata reference",
    { id: "two", avatarHistory: [oldRef] },
  ],
  [
    "an absolute file URL in another role",
    { id: "two", icon: "file:///c:/data/agent-manager/agents/ONE/old.png" },
  ],
  [
    "an asset in the current role",
    { id: "one", assets: [{ path: "./old.png" }] },
  ],
])("keeps an old avatar shared by %s", async (_name, reference) => {
  const form = edit({ avatarHistory: ["old.png"] });
  const draft = createAgentAvatarDraft("one", form);
  await draft.markRemoval("old.png", form);
  form.avatarHistory = [];
  mocks.list.mockResolvedValue({
    agents: [{ id: "one" }, reference],
    issues: [],
  });
  await draft.finish(form);
  expect(mocks.trash).not.toHaveBeenCalled();
});

it("preserves a replaced old avatar and a history entry pointing into an import batch", async () => {
  const imported = "assets/import-batch/old.png";
  const form = edit({ avatarHistory: ["old.png", imported] });
  const draft = createAgentAvatarDraft("one", form);
  await draft.markRemoval("old.png", form);
  await draft.markRemoval(imported, form);
  form.avatarHistory = [];
  mocks.lstat.mockImplementation(async (path) =>
    path === directory ? { isDirectory: true, isSymlink: false } : file(2)
  );
  await draft.finish(form);
  expect(mocks.trash).not.toHaveBeenCalled();
  expect(mocks.privatePath.mock.calls).toEqual([
    ["one", "old.png"],
    ["one", "old.png"],
  ]);
});

it("recycles a prepared addition that was withdrawn after a failed configuration save", async () => {
  const form = edit();
  const draft = createAgentAvatarDraft("one", form);
  const name = await draft.stage(picture(), "png", form);
  form.avatarHistory = [name];
  await draft.prepare(form);
  expect(mocks.trash).not.toHaveBeenCalled();
  draft.pending(form)[0].revert();
  await draft.finish(form);
  expect(mocks.trash).toHaveBeenCalledExactlyOnceWith(`${directory}/${name}`);
});
