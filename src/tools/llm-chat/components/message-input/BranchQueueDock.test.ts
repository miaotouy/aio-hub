import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { reactive, ref } from "vue";
import { textMessageParts } from "@/shared/chat/content";
import { mentionMarker } from "@/shared/chat/session-mentions";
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
  mocks.chat = reactive({
    currentSessionDetail: { id: "session", activeLeafId: "leaf" },
    branchQueue: new Map([["run", run]]),
    queueBranchOf: new Map(),
  });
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
  mount(BranchQueueDock, {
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
  const entry = mocks.chat.branchQueue.get("run").pendingBranch.entries[0];
  const source = { sessionId: "source", label: "来源", leafId: "original-leaf" };
  const text = "raw {{macro}} " + mentionMarker("queued", source.label);
  entry.input.text = text;
  entry.input.sessionMentions = { queued: source };
  entry.user.content = textMessageParts("expanded " + mentionMarker("queued", source.label));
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
      text,
      sessionMentions: { queued: source },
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

it.each(["localHandoff", "remoteHandoff"])(
  "switches the selected sending time through the backend for %s",
  async (handoff) => {
    const run = mocks.chat.branchQueue.get("run");
    run.pendingBranch[handoff] = "previous-run";
    mocks.updateQueue.mockImplementation(async ({ action }) => ({
      ...run,
      revision: run.revision + 1,
      pendingBranch: {
        ...run.pendingBranch,
        interject: action === "interject",
      },
    }));
    const wrapper = mountDock();
    const radios = () =>
      wrapper.findAll<HTMLInputElement>('input[type="radio"]');
    expect(radios().map((radio) => radio.element.checked)).toEqual([
      true,
      false,
    ]);

    await radios()[1].trigger("click");
    await flushPromises();
    expect(mocks.updateQueue).toHaveBeenLastCalledWith({
      id: "run",
      action: "interject",
    });
    expect(radios().map((radio) => radio.element.checked)).toEqual([
      false,
      true,
    ]);

    await radios()[0].trigger("click");
    await flushPromises();
    expect(mocks.updateQueue).toHaveBeenLastCalledWith({
      id: "run",
      action: "wait",
    });
    expect(radios().map((radio) => radio.element.checked)).toEqual([
      true,
      false,
    ]);
  }
);
