// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { h, nextTick, Teleport } from "vue";
import { expect, it, vi } from "vitest";
import MessageProcess from "../MessageProcess.vue";
import type { MessageProcessSlot } from "../../../utils/messageProcesses";

it("keeps the external stop action mounted when live steps are collapsed", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  const host = document.createElement("div");
  document.body.append(host);
  const stop = vi.fn();
  const process: MessageProcessSlot = {
    id: "process:live",
    kind: "process",
    message: {} as MessageProcessSlot["message"],
    members: [],
    groupId: "group",
    bounded: true,
    expanded: true,
    active: true,
  };
  const wrapper = mount(MessageProcess, {
    props: { process },
    slots: {
      default: () =>
        h(Teleport, { to: host }, h("button", { onClick: stop }, "Stop")),
    },
  });
  try {
    const button = host.querySelector("button")!;
    await wrapper.setProps({ process: { ...process, expanded: false } });
    expect(wrapper.get(".process-viewport").isVisible()).toBe(false);
    expect(host.querySelector("button")).toBe(button);
    button.click();
    expect(stop).toHaveBeenCalledOnce();
    await wrapper.setProps({
      process: { ...process, expanded: false, active: false },
    });
    expect(host.querySelector("button")).toBeNull();
  } finally {
    wrapper.unmount();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("follows a growing live group, pauses for reading and resumes when reopened; history reopens at the top", async () => {
  const callbacks: ResizeObserverCallback[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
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
    slots: { default: () => h("button", "Tool details") },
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
    const resize = (size = 200) =>
      callbacks[callbacks.length - 1](
        [
          {
            target: viewport.element,
            contentRect: new DOMRect(0, 0, 400, size),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver
      );
    resize();
    expect(top).toBe(800);
    resize(150);
    await nextTick();
    const floor = () =>
      viewport.element.style.getPropertyValue("--live-height");
    expect(floor()).toBe("200px");
    await viewport.get(".process-steps button").trigger("click");
    // The closing transition can report the previous height before reaching
    // the collapsed size. Both measurements must leave the viewport free to shrink.
    resize();
    resize(80);
    await nextTick();
    expect(floor()).toBe("");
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
    // Reopening live steps should show the latest step and resume following.
    viewport.element.scrollTop = 300;
    await viewport.trigger("scroll");
    await wrapper.setProps({ process: { ...process, expanded: false } });
    expect(floor()).toBe("");
    height = 2200;
    await wrapper.setProps({ process });
    await flushPromises();
    expect(wrapper.get(".process-viewport").element).toBe(viewport.element);
    expect(top).toBe(2000);
    height = 2400;
    resize();
    await nextTick();
    expect(floor()).toBe("200px");
    expect(top).toBe(2200);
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
