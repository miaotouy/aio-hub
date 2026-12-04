import { shallowMount, flushPromises } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { textMessageParts } from "@/shared/chat/content";
import BranchQueueDock from "./BranchQueueDock.vue";

const mocks = vi.hoisted(() => ({
  chat: {} as any,
  input: {} as any,
  updateQueue: vi.fn(),
  handle: vi.fn(),
  merge: vi.fn(),
  focus: vi.fn(),
}));
vi.mock("../../stores/llmChatStore", () => ({
  useLlmChatStore: () => mocks.chat,
}));
vi.mock("../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => mocks.input,
}));
vi.mock("@/services/backend-chat-generation-client", () => ({
  backendChatGenerationClient: { updateQueue: mocks.updateQueue },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: mocks.handle }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  const run = {
    id: "run",
    sessionId: "session",
    revision: 1,
    status: "queued",
    branchAnchorId: "leaf",
    binding: { profileId: "profile", modelId: "model" },
    pendingBranch: {
      targetId: "leaf",
      entries: [
        {
          preview: "raw {{macro}}",
          input: {
            text: "raw {{macro}}",
            virtualAttachments: [
              {
                id: "text",
                kind: "text",
                title: "material",
                text: "full text",
              },
            ],
          },
          user: {
            id: "user",
            content: textMessageParts("expanded text"),
            attachments: [{ id: "image", name: "image.png" }],
          },
        },
      ],
    },
  };
  mocks.chat = {
    currentSessionDetail: { id: "session", activeLeafId: "leaf" },
    branchQueue: new Map([["run", run]]),
    queueBranchOf: new Map(),
  };
  mocks.input = {
    ready: Promise.resolve(),
    activeSessionId: ref("session"),
    mergeDraft: mocks.merge,
    requestEditorFocus: mocks.focus,
  };
  mocks.updateQueue.mockResolvedValue({
    ...run,
    revision: 2,
    status: "cancelled",
    pendingBranch: undefined,
  });
});
const mountDock = () =>
  shallowMount(BranchQueueDock, {
    global: { stubs: { AttachmentCard: true, VirtualTextAttachments: true } },
  });
const click = async (wrapper: ReturnType<typeof mountDock>, label: string) => {
  await wrapper
    .findAll("button")
    .find((button) => button.text() === label)!
    .trigger("click");
  await flushPromises();
};
it("restores original input and attachments after backend removal succeeds", async () => {
  const wrapper = mountDock();
  expect(wrapper.findComponent({ name: "AttachmentCard" }).exists()).toBe(true);
  await click(wrapper, "撤回修改");
  expect(mocks.updateQueue).toHaveBeenCalledWith({
    id: "run",
    action: "remove",
    inputId: "user",
  });
  expect(mocks.merge).toHaveBeenCalledWith(
    "session",
    expect.objectContaining({
      text: "raw {{macro}}",
      attachments: [{ id: "image", name: "image.png" }],
      virtualAttachments: [expect.objectContaining({ text: "full text" })],
    })
  );
  expect(mocks.focus).toHaveBeenCalledOnce();
  expect(mocks.chat.branchQueue.has("run")).toBe(false);
});
it("deletes independently from the composer", async () => {
  await click(mountDock(), "删除");
  expect(mocks.updateQueue).toHaveBeenCalledOnce();
  expect(mocks.merge).not.toHaveBeenCalled();
});
it("retains the queued input and composer when processing has already started", async () => {
  mocks.updateQueue.mockRejectedValueOnce(Error("already claimed"));
  await click(mountDock(), "撤回修改");
  expect(mocks.merge).not.toHaveBeenCalled();
  expect(mocks.chat.branchQueue.has("run")).toBe(true);
  expect(mocks.handle).toHaveBeenCalledOnce();
});
