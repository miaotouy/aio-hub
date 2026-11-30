import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import ElementPlus from "element-plus";
import MessageNavigator from "../MessageNavigator.vue";
vi.mock("@vueuse/core", () => ({
  useScroll: () => ({ arrivedState: { top: false, bottom: false } }),
  useThrottleFn: (fn: () => void) => fn,
}));
it("one long question still has a keyboard-accessible navigation point that targets the original user node", async () => {
  const wrapper = mount(MessageNavigator, {
    props: {
      scrollElement: null,
      compact: true,
      messageCount: 1,
      currentIndex: 1,
      points: [
        {
          id: "question",
          anchorNodeId: "user-node",
          kind: "user",
          label: "如何整理消息列表？",
          startNodeId: "user-node",
          endNodeId: "last-tool",
        },
      ],
    },
    global: { plugins: [ElementPlus] },
  });
  try {
    const point = wrapper.get('button[aria-current="step"]');
    expect(point.attributes("aria-label")).toContain("如何整理消息列表？");
    await point.trigger("click");
    expect(wrapper.emitted("navigate")).toEqual([["user-node"]]);
    await wrapper.get('button[aria-label="跳转到底部"]').trigger("click");
    expect(wrapper.emitted("scroll-to-bottom")).toHaveLength(1);
  } finally {
    wrapper.unmount();
  }
});

it("shares one preview across message types and preserves original anchors for inactive summaries", async () => {
  vi.useFakeTimers();
  const wrapper = mount(MessageNavigator, {
    attachTo: document.body,
    props: {
      scrollElement: null,
      messageCount: 2,
      currentIndex: 1,
      points: [
        {
          id: "user",
          anchorNodeId: "user",
          kind: "user",
          label: "问题",
          startNodeId: "user",
          endNodeId: "user",
        },
        {
          id: "summary",
          anchorNodeId: "summary",
          kind: "compression",
          label: "上下文压缩 · 17 条消息 · 已停用",
          startNodeId: "summary",
          endNodeId: "summary",
          compression: { enabled: false, compressedNodeIds: ["user"] },
        },
      ],
    },
    global: { plugins: [ElementPlus] },
  });
  try {
    const buttons = wrapper.findAll(".navigation-point");
    await buttons[0].trigger("focusin");
    // 键盘聚焦屏外刻度会先触发轨道的原生滚动。
    await wrapper.get(".navigation-points").trigger("scroll");
    await vi.advanceTimersByTimeAsync(160);
    expect(document.querySelectorAll(".navigation-preview")).toHaveLength(1);
    expect(document.querySelector(".navigation-preview")?.textContent).toBe(
      "用户消息 · 问题"
    );
    await buttons[1].trigger("focusin");
    await vi.advanceTimersByTimeAsync(160);
    expect(document.querySelectorAll(".navigation-preview")).toHaveLength(1);
    expect(
      document.querySelector(".navigation-preview")?.textContent
    ).toContain("17 条消息");
    expect(buttons[1].attributes("aria-current")).toBeUndefined();
    await buttons[1].trigger("click");
    expect(wrapper.emitted("navigate")).toEqual([["summary"]]);
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});

it("leaves the track free while browsing and returns to the latest reading item after pointer and focus leave", async () => {
  const wrapper = mount(MessageNavigator, {
    attachTo: document.body,
    props: {
      scrollElement: null,
      messageCount: 40,
      currentIndex: 1,
      points: Array.from({ length: 40 }, (_, i) => ({
        id: String(i),
        anchorNodeId: String(i),
        kind: "user" as const,
        label: String(i),
        startNodeId: String(i),
        endNodeId: String(i),
      })),
    },
    global: { plugins: [ElementPlus] },
  });
  try {
    const track = wrapper.get<HTMLElement>(".navigation-points");
    Object.defineProperty(track.element, "clientHeight", { value: 100 });
    vi.spyOn(track.element, "getBoundingClientRect").mockImplementation(
      () => ({ top: 0, bottom: 100 }) as DOMRect
    );
    const buttons = wrapper.findAll<HTMLButtonElement>(".navigation-point");
    buttons.forEach((button, index) => {
      vi.spyOn(button.element, "getBoundingClientRect").mockImplementation(
        () =>
          ({
            top: index * 20 - track.element.scrollTop,
            bottom: index * 20 + 18 - track.element.scrollTop,
            height: 18,
          }) as DOMRect
      );
    });
    await wrapper.setProps({ currentIndex: 20 });
    await wrapper.vm.$nextTick();
    expect(track.element.scrollTop).toBeGreaterThan(300);
    await wrapper.get(".message-navigator").trigger("pointerenter");
    track.element.scrollTop = 0;
    await buttons[0].trigger("focusin");
    await wrapper.setProps({ currentIndex: 30 });
    await wrapper.get(".message-navigator").trigger("pointerleave");
    expect(track.element.scrollTop).toBe(0);
    await buttons[0].trigger("focusout", { relatedTarget: document.body });
    await wrapper.vm.$nextTick();
    expect(track.element.scrollTop).toBeGreaterThan(500);
    const current = buttons[29].element.getBoundingClientRect();
    expect(current.top).toBeGreaterThanOrEqual(0);
    expect(current.bottom).toBeLessThanOrEqual(100);
  } finally {
    wrapper.unmount();
  }
});
