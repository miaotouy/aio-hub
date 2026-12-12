// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { defineComponent, markRaw, nextTick, ref } from "vue";
import { mount, enableAutoUnmount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolConfig } from "@/presentation/tools";
import { useToolsStore } from "@/stores/tools";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import HomePage from "../HomePage.vue";

const { messages, detachByClick } = vi.hoisted(() => ({
  detachByClick: vi.fn(),
  messages: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/composables/useDetachable", () => ({ detachByClick }));

vi.mock("@/composables/useDetachedManager", () => ({
  useDetachedManager: () => ({
    closeWindow: vi.fn(),
    focusWindow: vi.fn(),
    initialize: vi.fn(),
    isDetached: vi.fn(() => false),
  }),
}));

vi.mock("@/utils/customMessage", () => ({
  customMessage: messages,
}));

const TestIcon = markRaw(defineComponent({ template: "<span />" }));
const TestComponent = () => Promise.resolve(TestIcon);

function createTool(index: number): ToolConfig {
  return {
    name: `工具 ${index}`,
    path: `/tool-${index}`,
    icon: TestIcon,
    component: TestComponent,
    description: `工具 ${index} 描述`,
    category: index <= 3 ? "A" : "B",
    version: "1.0.0",
  };
}

const DraggableStub = defineComponent({
  name: "VueDraggableNext",
  props: {
    modelValue: { type: Array, required: true },
  },
  emits: ["update:modelValue", "start", "end"],
  template: '<div class="draggable-stub"><slot /></div>',
});

const DropdownStub = defineComponent({
  name: "ElDropdown",
  emits: ["command"],
  template: '<div class="dropdown-stub"><slot /><slot name="dropdown" /></div>',
});

enableAutoUnmount(afterEach);
function mountHomePage(paths: string[] = []) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useToolsStore(pinia);
  const settings = useAppSettingsStore(pinia);
  settings.settings.homeTiles = paths.map((path) => ({ path }));
  store.tools.push(
    ...Array.from({ length: 7 }, (_, index) => createTool(index + 1))
  );
  const active = ref(true);
  const host = defineComponent({
    components: { HomePage },
    setup: () => ({ active }),
    template: '<KeepAlive><HomePage v-if="active" /></KeepAlive>',
  });
  const wrapper = mount(host, {
    global: {
      plugins: [pinia],
      stubs: {
        HomeDoodle: true,
        HomeOptions: true,
        RouterLink: { template: "<a><slot /></a>" },
        VueDraggableNext: DraggableStub,
        ElButton: true,
        ElDropdown: DropdownStub,
        ElDropdownItem: true,
        ElDropdownMenu: true,
      },
    },
  });
  return { store, settings, wrapper, active };
}

describe("首页磁贴", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("keeps the directory open for consecutive pins, then shows tiles when returning from another page", async () => {
    const { store, wrapper, active } = mountHomePage();
    wrapper
      .findAllComponents(DropdownStub)[0]
      .vm.$emit("command", "toggle-pin");
    await nextTick();
    await wrapper.findAll(".tool-pin-action")[6].trigger("click");
    expect(store.homeTiles).toEqual([{ path: "/tool-1" }, { path: "/tool-7" }]);
    active.value = false;
    await nextTick();
    active.value = true;
    await nextTick();
    expect(
      wrapper.findAll(".tile-launch").map((el) => el.attributes("title"))
    ).toEqual(["工具 1", "工具 7"]);
    await wrapper.find(".home-toolbar button").trigger("click");
    await wrapper
      .get('.home-tile:last-child button[title="从首页移除"]')
      .trigger("click");
    await wrapper
      .get('.home-tile:last-child button[title="从首页移除"]')
      .trigger("click");
    expect(wrapper.findAll(".tool-pin-action")).toHaveLength(7);
  });

  it("only closes the main tab after the new window opens and keeps the tile pinned", async () => {
    const { store, wrapper } = mountHomePage(["/tool-1"]);
    store.openTool("/tool-1");
    detachByClick.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const tile = wrapper.getComponent(DropdownStub);
    tile.vm.$emit("command", "detach");
    await nextTick();
    expect(store.openedToolPaths).toEqual(["/tool-1"]);

    await wrapper.get(".search-input").setValue("工具 1");
    wrapper.getComponent(DropdownStub).vm.$emit("command", "detach");
    await nextTick();
    expect(store.openedToolPaths).toEqual([]);
    expect(store.recentToolPaths[0]).toBe("/tool-1");
    expect(store.homeTiles).toEqual([{ path: "/tool-1" }]);
  });

  it("searches across categories with pinned matches first and restores the previous category on Escape", async () => {
    const { wrapper } = mountHomePage(["/tool-7"]);
    await wrapper.find(".catalog-divider button").trigger("click");
    await wrapper.findAll(".sidebar-item")[1].trigger("click");
    expect(wrapper.findAll(".tool-card")).toHaveLength(3);
    await wrapper.find(".search-input").setValue("工具");
    expect(wrapper.findAll(".tool-card")).toHaveLength(7);
    expect(wrapper.find(".tool-name").text()).toBe("工具 7");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.findAll(".tool-card")).toHaveLength(3);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.findAll(".tile-launch")).toHaveLength(1);
  });

  it("falls back to the directory for unavailable tiles and keeps their position when reordering", async () => {
    const { wrapper, store, settings } = mountHomePage([
      "/tool-1",
      "/missing",
      "/tool-2",
    ]);
    await wrapper.find(".home-toolbar button").trigger("click");
    const drag = wrapper.findComponent(DraggableStub);
    drag.vm.$emit("update:modelValue", [...drag.props("modelValue")].reverse());
    await nextTick();
    expect(store.homeTiles.map((t) => t.path)).toEqual([
      "/tool-2",
      "/missing",
      "/tool-1",
    ]);
    settings.update({ toolsVisible: { "tool-1": false, "tool-2": false } });
    await nextTick();
    expect(wrapper.findAll(".tool-card")).toHaveLength(5);
  });
});
