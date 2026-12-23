// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import WorkspaceFoldersPanel from "./WorkspaceFoldersPanel.vue";

const api = vi.hoisted(() => ({
  workspace: vi.fn(),
  exists: vi.fn(),
  readDir: vi.fn(),
  lstat: vi.fn(),
  writeText: vi.fn(),
  openPath: vi.fn(),
  revealItemInDir: vi.fn(),
  show: vi.fn(),
}));
const chat = reactive<{
  currentSessionId: string | null;
  newSessionDraft: { index: { id: string } } | null;
}>({ currentSessionId: null, newSessionDraft: null });
vi.mock("../../stores/llmChatStore", () => ({ useLlmChatStore: () => chat }));
vi.mock("@/services/backend-sessions-client", () => ({
  backendSessionsClient: api,
}));
vi.mock("@/platform/native/clipboard", () => api);
vi.mock("@/platform/native/opener", () => api);
vi.mock("@/platform/native/fs", () => api);
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/modules/assets", () => ({
  toLocalAssetUrl: (path: string) => `asset:${path}`,
}));
vi.mock("@/composables/useImageViewer", () => ({ useImageViewer: () => api }));
vi.mock("@/composables/useVideoViewer", () => ({ useVideoViewer: () => ({}) }));
vi.mock("@/composables/useAudioViewer", () => ({ useAudioViewer: () => ({}) }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));

const file = (name: string) => ({ name, isFile: true });
const mountPanel = () =>
  mount(WorkspaceFoldersPanel, {
    attachTo: document.body,
    global: { stubs: { FileIcon: true, BaseDialog: true } },
  });
enableAutoUnmount(afterEach);

async function directoryAction(
  wrapper: ReturnType<typeof mountPanel>,
  label: string
) {
  await wrapper.get('button[aria-label="更多目录操作"]').trigger("click");
  const item = await vi.waitFor(() => {
    const target = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((el) => el.textContent?.trim() === label);
    if (!target) throw Error(label);
    return target;
  });
  item.click();
  await flushPromises();
}

describe("工作区目录", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chat.currentSessionId = null;
    chat.newSessionDraft = null;
    api.workspace.mockImplementation(
      async (id?: string) => `/root/${id ?? "global"}`
    );
    api.exists.mockResolvedValue(true);
    api.readDir.mockResolvedValue([]);
    api.lstat.mockResolvedValue({ isFile: true, size: 100 });
  });

  it("草稿使用全局目录，保存后跟随会话，浏览空目录时保留按需创建", async () => {
    chat.currentSessionId = "first";
    chat.newSessionDraft = { index: { id: "first" } };
    api.exists.mockResolvedValue(false);
    const wrapper = mountPanel();
    await flushPromises();
    expect(api.exists).toHaveBeenLastCalledWith("/root/global");
    expect(api.workspace.mock.calls).toEqual([[undefined, false]]);
    await directoryAction(wrapper, "在文件管理器中打开");
    expect(api.openPath).toHaveBeenCalledWith("/root/global");
    chat.newSessionDraft = null;
    for (const id of ["first", "second"]) {
      chat.currentSessionId = id;
      await flushPromises();
      expect(api.workspace).toHaveBeenLastCalledWith(id, false);
      await directoryAction(wrapper, "在文件管理器中打开");
      expect(api.workspace).toHaveBeenLastCalledWith(id, true);
      expect(api.openPath).toHaveBeenLastCalledWith(`/root/${id}`);
    }
    chat.currentSessionId = null;
    await flushPromises();
    expect(api.exists).toHaveBeenLastCalledWith("/root/global");
  });

  it("切换会话后丢弃旧子目录迟到的列表和筛选条件", async () => {
    chat.currentSessionId = "first";
    let finish!: (entries: ReturnType<typeof file>[]) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    api.readDir
      .mockResolvedValueOnce([{ name: "notes", isDirectory: true }])
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce([file("current.md")]);
    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.get('button[title="notes"]').trigger("click");
    await flushPromises();
    expect(api.readDir).toHaveBeenLastCalledWith("/root/first/notes");
    await wrapper.get('button[aria-label="筛选当前目录"]').trigger("click");
    await wrapper.get("input").setValue("old");
    chat.currentSessionId = "second";
    await flushPromises();
    finish([file("old.md")]);
    await flushPromises();
    expect(api.readDir).toHaveBeenLastCalledWith("/root/second");
    expect(wrapper.findAll("li").map((row) => row.text())).toEqual([
      "current.md",
    ]);
  });

  it("从全局子目录预览图片，其他文件只在文件管理器中定位", async () => {
    chat.currentSessionId = "first";
    api.readDir.mockImplementation(async (path: string) => {
      if (path === "/root/global") return [{ name: "art", isDirectory: true }];
      if (path === "/root/global/art")
        return [file("01.PNG"), file("setup.exe")];
      return [];
    });
    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.get('button[aria-pressed="false"]').trigger("click");
    await flushPromises();
    await wrapper.get('button[title="art"]').trigger("click");
    await flushPromises();
    await directoryAction(wrapper, "复制路径");
    expect(api.writeText).toHaveBeenCalledWith("/root/global/art");
    await wrapper.get('button[aria-label="筛选当前目录"]').trigger("click");
    await wrapper.get("input").setValue("png");
    await wrapper.get("li button").trigger("click");
    await flushPromises();
    expect(api.show).toHaveBeenCalledWith("asset:/root/global/art/01.PNG");
    await wrapper.get("input").setValue("exe");
    await wrapper.get("li button").trigger("click");
    await flushPromises();
    expect(api.revealItemInDir).toHaveBeenCalledWith(
      "/root/global/art/setup.exe"
    );
    expect(api.openPath).not.toHaveBeenCalled();
    await wrapper.get("input").trigger("keydown", { key: "Escape" });
    expect(wrapper.findAll("li")).toHaveLength(2);
    await wrapper.get('button[aria-label="返回上一级"]').trigger("click");
    await flushPromises();
    expect(api.readDir).toHaveBeenLastCalledWith("/root/global");
  });
});
