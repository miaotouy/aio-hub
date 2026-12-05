// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import MessageProcessStep from "../MessageProcessStep.vue";
import { provideProcessStepViewport } from "../../../composables/ui/useProcessStepViewport";
import { provideRendererReadingInteraction } from "@/tools/rich-text-renderer/composables/useRendererDisplay";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  let intersect!: (records: unknown[]) => void;
  let measure!: (records: unknown[]) => void;
  const unobserve = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof intersect) {
        intersect = callback;
      }
      observe() {}
      unobserve = unobserve;
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: typeof measure) {
        measure = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const eager = ref(false);
  const wrapper = mount(
    defineComponent({
      setup() {
        const viewport = ref<HTMLElement | null>(null);
        provideProcessStepViewport(viewport);
        provideRendererReadingInteraction(ref(true), viewport);
        return () =>
          h("div", { ref: viewport }, [
            h(
              MessageProcessStep,
              { eager: eager.value },
              {
                default: () => h("input", { value: "draft" }),
              }
            ),
          ]);
      },
    }),
    { attachTo: document.body }
  );
  const shell = wrapper.get(".process-step-shell");
  return {
    wrapper,
    shell,
    eager,
    unobserve,
    async visible(value: boolean) {
      intersect([{ target: shell.element, isIntersecting: value }]);
      await nextTick();
    },
    async height(value: number) {
      measure([
        { target: shell.element, borderBoxSize: [{ blockSize: value }] },
      ]);
      await nextTick();
    },
  };
}

it("mounts nearby steps, recycles offscreen content and retains measured space", async () => {
  const probe = setup();
  try {
    await nextTick();
    expect(probe.shell.find("input").exists()).toBe(false);
    await probe.visible(true);
    expect(probe.shell.get("input").element.value).toBe("draft");
    await probe.height(180);
    await probe.visible(false);
    expect(probe.shell.find("input").exists()).toBe(false);
    expect((probe.shell.element as HTMLElement).style.height).toBe("180px");
    await probe.visible(true);
    expect(probe.shell.find("input").exists()).toBe(true);
    expect((probe.shell.element as HTMLElement).style.height).toBe("");
  } finally {
    probe.wrapper.unmount();
  }
  expect(probe.unobserve).toHaveBeenCalledOnce();
});

it("keeps an interacted step and its editor state when scrolled away", async () => {
  const probe = setup();
  try {
    await nextTick();
    await probe.visible(true);
    const input = probe.shell.get("input");
    await input.trigger("pointerdown");
    await input.setValue("edited draft");
    await probe.visible(false);
    expect(probe.shell.get("input").element).toBe(input.element);
    expect(input.element.value).toBe("edited draft");
  } finally {
    probe.wrapper.unmount();
  }
});

it("keeps the live tail mounted outside the viewport and releases it when finished", async () => {
  const probe = setup();
  try {
    await nextTick();
    probe.eager.value = true;
    await nextTick();
    expect(probe.shell.find("input").exists()).toBe(true);
    probe.eager.value = false;
    await nextTick();
    expect(probe.shell.find("input").exists()).toBe(false);
  } finally {
    probe.wrapper.unmount();
  }
});

it("preserves a text selection until it is cleared", async () => {
  const probe = setup();
  const selection = document.getSelection()!;
  try {
    await nextTick();
    await probe.visible(true);
    const range = document.createRange();
    range.selectNode(probe.shell.get("input").element);
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await nextTick();
    await probe.visible(false);
    expect(probe.shell.find("input").exists()).toBe(true);
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await nextTick();
    expect(probe.shell.find("input").exists()).toBe(false);
  } finally {
    selection.removeAllRanges();
    probe.wrapper.unmount();
  }
});
