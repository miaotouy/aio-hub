// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h, ref } from "vue";
import CompanionSessionHost from "../CompanionSessionHost.vue";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  offRegistry: vi.fn(),
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  subAgentTasks: {
    subscribe: mocks.subscribe.mockImplementation(() => mocks.offRegistry),
  },
}));
vi.mock("../CompanionSessionPip.vue", () => ({
  default: defineComponent({
    props: ["panels"],
    setup: (props) => () =>
      props.panels.length ? h("article", { "data-companion": "" }) : null,
  }),
}));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: defineComponent({ setup: () => () => null }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
const open = ref(false);
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({ windowLabel: "main" }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useChatWorkspace", () => ({
  useChatWorkspace: () => ({
    workspaceUi: {
      value: {
        get sessions() {
          return {
            parent: {
              panels: open.value
                ? [{ placement: "pip", windowLabel: "main" }]
                : [],
            },
          };
        },
      },
    },
    closePanel: () => {
      open.value = false;
    },
  }),
}));
const wrappers: ReturnType<typeof mount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  open.value = false;
  vi.clearAllMocks();
});

// The observer outlives toggling the view; unmounting only releases its subscription.
it("keeps backend observation alive while the companion view is closed", async () => {
  const wrapper = mount(CompanionSessionHost);
  wrappers.push(wrapper);
  await flushPromises();
  expect(mocks.subscribe).toHaveBeenCalledTimes(1);
  expect(wrapper.find("[data-companion]").exists()).toBe(false);
  open.value = true;
  await flushPromises();
  expect(wrapper.find("[data-companion]").exists()).toBe(true);
  open.value = false;
  await flushPromises();
  expect(mocks.offRegistry).not.toHaveBeenCalled();
  wrapper.unmount();
  wrappers.pop();
  expect(mocks.offRegistry).toHaveBeenCalledTimes(1);
});
