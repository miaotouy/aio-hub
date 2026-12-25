// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { expect, it } from "vitest";
import WorkspaceRouteCache from "@/components/WorkspaceRouteCache.vue";
import type { ShellPalette } from "@/shared/windowShell";
import { provideWindowShell, usePageShell } from "../useWindowShell";

it("only lets the active workspace style its window, even when a cached page changes", async () => {
  const page = ref("chat");
  const palette = ref<ShellPalette>("snow");
  const Chat = defineComponent({
    setup() {
      usePageShell(() => palette.value);
      return () => h("div");
    },
  });
  const Other = defineComponent(() => () => h("div"));
  const wrapper = mount(
    defineComponent({
      setup() {
        const frame = provideWindowShell();
        return () =>
          h("main", { class: frame.value }, [
            h(WorkspaceRouteCache, {
              component: h(page.value === "chat" ? Chat : Other),
              cacheKey: page.value,
              cachedKeys: ["chat", "other"],
            }),
          ]);
      },
    })
  );
  try {
    await nextTick();
    const snow = wrapper.classes();
    expect(snow.length).toBeGreaterThan(0);
    page.value = "other";
    await nextTick();
    expect(wrapper.classes()).toEqual([]);
    palette.value = "radio";
    await nextTick();
    expect(wrapper.classes()).toEqual([]);
    page.value = "chat";
    await nextTick();
    expect(wrapper.classes().length).toBeGreaterThan(0);
    expect(wrapper.classes()).not.toEqual(snow);
    palette.value = "snow";
    await nextTick();
    expect(wrapper.classes()).toEqual(snow);
  } finally {
    wrapper.unmount();
  }
});
