// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { reactive } from "vue";
import ElementPlus from "element-plus";
import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_AGENT_EXTENSION_CONFIG } from "@/shared/agents/types";
import type { ToolDescriptor } from "@/shared/runtime/tools";
const probe = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("@/services/tool-catalog", async () => {
  const { ref, shallowRef } = await import("vue");
  return {
    toolCatalog: {
      snapshot: shallowRef<ToolDescriptor[]>([]),
      error: ref<string>(),
      isReady: () => true,
      refresh: probe.refresh,
    },
  };
});
vi.mock("@/tools/tool-calling/composables/useToolCalling", async () => {
  const { toolCatalog } = await import("@/services/tool-catalog");
  return {
    useToolCalling: () => ({
      getDiscoveredExtensions: () =>
        toolCatalog.snapshot.value.filter((t) => t.enabled && t.hasContext),
    }),
  };
});
vi.mock("@/presentation/tools", () => ({
  toolPresentationRegistry: { get: () => undefined },
}));
import { toolCatalog } from "@/services/tool-catalog";
import EnvironmentSection from "./EnvironmentSection.vue";
const available = (id: string) =>
  ({ id, name: id, enabled: true, hasContext: true }) as ToolDescriptor;
function fixture() {
  const form = reactive({
    extensionConfig: {
      ...structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      enabled: true,
      extensionToggles: {
        available: true,
        missing: true,
        another: true,
        disabled: false,
      },
    },
  });
  const wrapper = mount(EnvironmentSection, {
    global: { plugins: [ElementPlus], provide: { "agent-edit-form": form } },
  });
  return { form, wrapper };
}
beforeEach(() => {
  toolCatalog.snapshot.value = [available("available")];
  toolCatalog.error.value = undefined;
  probe.refresh.mockReset().mockResolvedValue(undefined);
});
it("lets users disable one or all missing bindings while preserving valid and inactive choices", async () => {
  const { form, wrapper } = fixture();
  try {
    await flushPromises();
    const rows = wrapper.findAll(".unavailable-binding");
    expect(rows).toHaveLength(2);
    await rows[0].find("button").trigger("click");
    expect(form.extensionConfig.extensionToggles).toEqual({
      available: true,
      missing: false,
      another: true,
      disabled: false,
    });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "停用全部失效绑定")!
      .trigger("click");
    expect(
      JSON.parse(JSON.stringify(form)).extensionConfig.extensionToggles
    ).toEqual({
      available: true,
      missing: false,
      another: false,
      disabled: false,
    });
    expect(wrapper.findAll(".unavailable-binding")).toHaveLength(0);
  } finally {
    wrapper.unmount();
  }
});
it("offers retry after catalog failure without changing stored bindings", async () => {
  probe.refresh.mockImplementation(async () => {
    toolCatalog.error.value = "连接中断";
    throw Error("连接中断");
  });
  const { form, wrapper } = fixture();
  try {
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.findAll(".unavailable-binding")).toHaveLength(0);
    expect(form.extensionConfig.extensionToggles.missing).toBe(true);
    probe.refresh.mockImplementation(async () => {
      toolCatalog.error.value = undefined;
      toolCatalog.snapshot.value = [
        available("available"),
        available("missing"),
        available("another"),
      ];
    });
    await wrapper.find('[role="alert"] button').trigger("click");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.findAll(".unavailable-binding")).toHaveLength(0);
    expect(form.extensionConfig.extensionToggles.missing).toBe(true);
    expect(wrapper.findAll(".extension-item")).toHaveLength(3);
  } finally {
    wrapper.unmount();
  }
});
