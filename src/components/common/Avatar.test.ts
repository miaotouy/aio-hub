// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import Avatar from "./Avatar.vue";

const cache = vi.hoisted(() => ({
  acquireBlobUrlSync: vi.fn<() => string | null>(() => "blob:existing"),
  acquireBlobUrl: vi.fn(),
  releaseBlobUrl: vi.fn(),
}));
vi.mock("@/utils/avatarImageCache", () => cache);
vi.mock("@/config/preset-icons", () => ({
  LOBE_ICONS_MAP: {},
  LOCAL_ICONS_MAP: {},
}));
vi.mock("@/config/model-metadata", () => ({
  normalizeIconPath: (path: string) => path,
}));
vi.mock("@/composables/useThemeAwareIcon", () => ({}));

beforeEach(() => {
  vi.clearAllMocks();
});

it("loads once without waiting for intersection when a mounted avatar becomes eager", async () => {
  const src = "appdata://agent-manager/agents/a/assets/avatar.png";
  const wrapper = mount(Avatar, { props: { src, alt: "助手" } });
  try {
    expect(cache.acquireBlobUrlSync).not.toHaveBeenCalled();
    await wrapper.setProps({ lazy: false });
    expect(wrapper.get("img").attributes("src")).toBe("blob:existing");
    await wrapper.setProps({ lazy: true });
    await wrapper.setProps({ lazy: false });
    expect(cache.acquireBlobUrlSync).toHaveBeenCalledTimes(1);
    expect(cache.acquireBlobUrl).not.toHaveBeenCalled();
  } finally {
    wrapper.unmount();
  }
  expect(cache.releaseBlobUrl).toHaveBeenCalledExactlyOnceWith(src);
});
it("ignores late reads from a previous session and releases each acquired avatar once", async () => {
  const src = "appdata://agent-manager/agents/a/old.png";
  const next = "appdata://agent-manager/agents/b/new.png";
  let finish!: (value: string) => void;
  cache.acquireBlobUrlSync.mockReturnValueOnce(null);
  cache.acquireBlobUrl.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  const wrapper = mount(Avatar, { props: { src, lazy: false } });
  try {
    await wrapper.setProps({ src: next });
    expect(cache.releaseBlobUrl).not.toHaveBeenCalled();
    finish("blob:late");
    await flushPromises();
    expect(wrapper.get("img").attributes("src")).toBe("blob:existing");
    expect(cache.releaseBlobUrl).toHaveBeenCalledExactlyOnceWith(src);
  } finally {
    wrapper.unmount();
  }
  expect(cache.releaseBlobUrl).toHaveBeenCalledTimes(2);
  expect(cache.releaseBlobUrl).toHaveBeenLastCalledWith(next);
});
