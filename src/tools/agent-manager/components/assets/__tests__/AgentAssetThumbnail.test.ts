// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { shallowRef } from "vue";
const mocks = vi.hoisted(() => ({ path: vi.fn() }));
vi.mock("../../../services/agentPrivateAssetClient", () => ({
  getAgentPrivateAssetPath: mocks.path,
}));
vi.mock("@/platform/native/core", () => ({
  convertFileSrc: (path: string) => "asset:" + path,
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: vi.fn() }),
}));
import Thumbnail from "../AgentAssetThumbnail.vue";
const wrappers: ReturnType<typeof mount>[] = [];
const open = () => {
  const wrapper = mount(Thumbnail, {
    props: { agentId: "test-agent", assetPath: "assets/one.png" },
  });
  wrappers.push(wrapper);
  return wrapper;
};
beforeEach(() => mocks.path.mockReset());
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()));

it("allows retry after path lookup and image loading failures", async () => {
  mocks.path
    .mockRejectedValueOnce(Error("后台繁忙"))
    .mockResolvedValue("C:/one.png");
  const wrapper = open();
  await flushPromises();
  expect(wrapper.find("img").exists()).toBe(false);
  await wrapper.get("button").trigger("click");
  await flushPromises();
  expect(wrapper.get("img").attributes("src")).toBe("asset:C:/one.png");
  await wrapper.get("img").trigger("error");
  await wrapper.get("button").trigger("click");
  await flushPromises();
  expect(wrapper.get("img").attributes("src")).toBe("asset:C:/one.png");
  expect(mocks.path).toHaveBeenCalledTimes(3);
});

it("keeps the new asset preview when an earlier lookup finishes late", async () => {
  let resolve!: (path: string) => void;
  mocks.path
    .mockReturnValueOnce(
      new Promise<string>((done) => {
        resolve = done;
      })
    )
    .mockResolvedValue("C:/two.png");
  const wrapper = open();
  await wrapper.setProps({
    agentId: "next-agent",
    assetPath: "assets/two.png",
  });
  await flushPromises();
  expect(mocks.path).toHaveBeenLastCalledWith("next-agent", "assets/two.png");
  resolve("C:/one.png");
  await flushPromises();
  expect(wrapper.get("img").attributes("src")).toBe("asset:C:/two.png");
});

it("uses the session's staged preview and refreshes it after a draft change", async () => {
  const draft = shallowRef({ preview: (): string => "blob:first" });
  const wrapper = mount(Thumbnail, {
    props: { agentId: "test-agent", assetPath: "draft:one" },
    global: { provide: { "agent-asset-draft": draft } },
  });
  wrappers.push(wrapper);
  expect(wrapper.get("img").attributes("src")).toBe("blob:first");
  draft.value = { preview: () => "blob:next" };
  await flushPromises();
  expect(wrapper.get("img").attributes("src")).toBe("blob:next");
  expect(mocks.path).not.toHaveBeenCalled();
});
