// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { nextTick } from "vue";
import { expect, it, vi } from "vitest";
import MessageProcess from "../MessageProcess.vue";
import type { MessageProcessSlot } from "../../../utils/messageProcesses";

it("follows a growing live group, pauses for reading and resumes at the bottom; history reopens at the top", async () => {
  const callbacks: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    }
  );
  const process: MessageProcessSlot = {
    id: "process:test",
    kind: "process",
    message: {} as MessageProcessSlot["message"],
    members: [],
    groupId: "group",
    title: "steps",
    expanded: true,
    active: true,
    bounded: true,
  };
  const wrapper = mount(MessageProcess, {
    props: { process },
    slots: { default: "content" },
  });
  try {
    await flushPromises();
    const viewport = wrapper.get<HTMLElement>(".process-viewport");
    let height = 1000,
      top = 0;
    Object.defineProperties(viewport.element, {
      clientHeight: { get: () => 200 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height - 200));
        },
      },
    });
    const resize = () => callbacks[callbacks.length - 1]();
    resize();
    expect(top).toBe(800);
    viewport.element.scrollTop = 300;
    await viewport.trigger("scroll");
    height = 1400;
    resize();
    expect(top).toBe(300);
    viewport.element.scrollTop = 1200;
    await viewport.trigger("scroll");
    height = 1600;
    resize();
    expect(top).toBe(1400);
    // Stop on the input event, before a delayed native scroll event arrives.
    await viewport.trigger("wheel", { deltaY: -80 });
    height = 1800;
    resize();
    expect(top).toBe(1400);
    viewport.element.scrollTop = 1600;
    await viewport.trigger("wheel", { deltaY: 80 });
    height = 2000;
    resize();
    expect(top).toBe(1800);
    await wrapper.setProps({
      process: { ...process, active: false, expanded: false },
    });
    await wrapper.setProps({ process: { ...process, active: false } });
    await nextTick();
    expect(
      wrapper.get<HTMLElement>(".process-viewport").element.scrollTop
    ).toBe(0);
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});
