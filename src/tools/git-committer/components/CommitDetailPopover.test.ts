// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeText } from "@/platform/native/clipboard";
import { customMessage } from "@/utils/customMessage";
import CommitDetailPopover from "./CommitDetailPopover.vue";

vi.mock("@/platform/core/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/core/env")>()),
  isNativeRuntime: () => true,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn() },
}));

const hash = "75dc0330123456789abcdef0123456789abcdef012";
const mountPopover = () =>
  mount(CommitDetailPopover, {
    props: {
      commit: {
        hash,
        author: "tester",
        email: "tester@example.com",
        date: "2026-12-10T10:24:00Z",
        message: "Example commit",
      },
    },
    global: {
      stubs: {
        "el-popover": { template: "<div><slot /></div>" },
        "el-tooltip": { template: "<div><slot /></div>" },
        "el-icon": true,
      },
    },
  });

describe("commit hash copying on desktop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("navigator", { clipboard: undefined });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copies the full hash through the native clipboard and waits for completion", async () => {
    let finish!: () => void;
    vi.mocked(writeText).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    const wrapper = mountPopover();
    try {
      await wrapper.get(".detail-copy").trigger("click");
      expect(writeText).toHaveBeenCalledExactlyOnceWith(hash);
      expect(customMessage.success).not.toHaveBeenCalled();
      finish();
      await flushPromises();
      expect(customMessage.success).toHaveBeenCalledOnce();
      expect(customMessage.error).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });

  it("reports a native clipboard failure without claiming success", async () => {
    vi.mocked(writeText).mockRejectedValueOnce(new Error("clipboard busy"));
    const wrapper = mountPopover();
    try {
      await wrapper.get(".detail-copy").trigger("click");
      await flushPromises();
      expect(writeText).toHaveBeenCalledExactlyOnceWith(hash);
      expect(customMessage.error).toHaveBeenCalledOnce();
      expect(customMessage.success).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
    }
  });
});
