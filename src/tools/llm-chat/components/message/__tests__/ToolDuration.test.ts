// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import ToolDuration from "../ToolDuration.vue";

it("resumes each active call from its own start and freezes the batch at receipt time", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const first = { requestId: "a", toolName: "shell" };
  const second = { requestId: "b", toolName: "shell" };
  const wrapper = mount(ToolDuration, {
    props: {
      calls: [
        { ...first, status: "executing", startedAt: now - 3000 },
        { ...second, status: "awaiting_approval", startedAt: now - 1000 },
      ],
    },
  });
  try {
    expect(wrapper.text()).toBe("3.0s");
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.text()).toBe("4.0s");
    await wrapper.setProps({
      calls: [
        { ...first, status: "completed", durationMs: 4200 },
        { ...second, status: "executing", startedAt: now - 1000 },
      ],
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.text()).toBe("7.2s");
    await wrapper.setProps({
      calls: [
        { ...first, status: "success", durationMs: 4200 },
        { ...second, status: "error", durationMs: 3100 },
      ],
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.text()).toBe("7.3s");
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});
