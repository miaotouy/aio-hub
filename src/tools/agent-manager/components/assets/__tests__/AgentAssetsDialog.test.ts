// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import AgentAssetsDialog from "../AgentAssetsDialog.vue";

vi.mock("@/composables/useThemeAppearance", () => ({
  useThemeAppearance: () => ({ appearanceSettings: ref({}) }),
}));

vi.mock("../AgentAssetsManager.vue", async () => {
  const { default: BaseDialog } =
    await import("@/components/common/BaseDialog.vue");
  return {
    default: {
      components: { BaseDialog },
      setup: () => ({ child: ref(false) }),
      template: `
        <button data-edit @click="child = true">编辑资产</button>
        <BaseDialog v-model="child" title="编辑资产" :enable-transition="false">
          <textarea autofocus />
        </BaseDialog>
      `,
    },
  };
});

it("routes history keys in the asset dialog and returns focus after Escape from asset editing", async () => {
  const keydown = vi.fn();
  const wrapper = mount(AgentAssetsDialog, {
    attachTo: document.body,
    props: { modelValue: true, assets: [], agentId: "agent-1" },
    global: {
      directives: { loading: () => undefined },
      provide: { "agent-editor-history": { keydown } },
      stubs: {
        AgentHistoryControls: true,
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
  const press = (key: string, ctrlKey = false) => {
    const event = new KeyboardEvent("keydown", {
      key,
      ctrlKey,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement?.dispatchEvent(event);
    return event;
  };
  vi.useFakeTimers();
  try {
    await nextTick();
    expect(keydown).toHaveBeenCalledExactlyOnceWith(press("z", true));

    const edit = document.querySelector<HTMLButtonElement>("[data-edit]")!;
    edit.focus();
    edit.click();
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(document.querySelector("textarea"));
    press("z", true);
    expect(keydown).toHaveBeenCalledOnce();
    press("Escape");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(edit);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(keydown).toHaveBeenLastCalledWith(press("y", true));
    expect(keydown).toHaveBeenCalledTimes(2);
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});
