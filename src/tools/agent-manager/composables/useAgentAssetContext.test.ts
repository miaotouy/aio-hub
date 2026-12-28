// @vitest-environment jsdom
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import { expect, it, vi } from "vitest";
import { resolveMessageAsset } from "@/shared/agents/asset-bindings";
import type { ChatAgent } from "@/shared/agents/types";
import { provideMessageAssetContext } from "./useAgentAssetContext";

const { getLibraryCatalog, listLibraryOwners, listenImageLibraryChanges } =
  vi.hoisted(() => ({
    getLibraryCatalog: vi.fn(),
    listLibraryOwners: vi.fn(),
    listenImageLibraryChanges: vi.fn(),
  }));

vi.mock("@/services/imageLibrary", () => ({
  getLibraryCatalog,
  listLibraryOwners,
  listenImageLibraryChanges,
}));

function library(id: string, shortId: string): ChatAgent {
  return {
    id,
    shortId,
    name: id,
    createdAt: "",
    modelId: "",
    profileId: "",
    assets: [
      { id: "portrait", filename: "p.png", path: "p.png", type: "image" },
    ],
  };
}

it("loads only the profile that authored the message and the gallery addressed in its text", async () => {
  const profile = library("profile:original", "m7k3p9xa");
  const gallery = library("public:", "k7m3x9pa");
  const unrelated = library("profile:other", "another1");
  const ownerId = ref(profile.id);
  const ownRef = "aio-asset:/default/portrait";
  const sharedRef = "aio-asset://k7m3x9pa/default/portrait";
  const text = ref(`![原图](${ownRef}) ![背景](${sharedRef})`);
  const unload = vi.fn();
  listenImageLibraryChanges.mockResolvedValue(unload);
  listLibraryOwners.mockResolvedValue([profile, gallery, unrelated]);
  getLibraryCatalog.mockImplementation(async (id) =>
    [profile, gallery, unrelated].find((owner) => owner.id === id)
  );
  let context: ReturnType<typeof provideMessageAssetContext>;
  const wrapper = mount(
    defineComponent({
      setup() {
        context = provideMessageAssetContext(
          () => ownerId.value,
          () => [],
          () => text.value,
          () => undefined
        );
        return () =>
          [ownRef, sharedRef]
            .map((ref) => {
              const viewer = context.viewer.value;
              return viewer
                ? resolveMessageAsset(
                    ref,
                    viewer,
                    undefined,
                    context.libraries.value
                  )?.owner.id
                : undefined;
            })
            .join(" ");
      },
    })
  );
  await flushPromises();
  expect(wrapper.text()).toBe("profile:original public:");
  expect(getLibraryCatalog.mock.calls.map(([id]) => id)).toEqual([
    profile.id,
    gallery.id,
  ]);

  text.value = "没有图片";
  await flushPromises();
  expect(wrapper.text()).toBe("");
  wrapper.unmount();
  await flushPromises();
  expect(unload).toHaveBeenCalledTimes(1);
});
