// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import ChatMessage from "../ChatMessage.vue";
import type { ChatAgent } from "@/tools/agent-manager/types/agent";
import type { ChatMessageNode } from "../../types";

const settings = vi.hoisted(() => ({
  uiPreferences: {
    showModelInfo: true,
    showTimestamp: true,
    showTokenCount: false,
  },
}));
const { agents, readAgentAsset } = vi.hoisted(() => ({
  agents: [] as ChatAgent[],
  readAgentAsset: vi.fn(),
}));

vi.mock("../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({ currentSession: null }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    agents,
    getAgentById: (id: string) => agents.find((agent) => agent.id === id),
  }),
}));
vi.mock("@/tools/agent-manager/composables/useAgentStorage", () => ({
  useAgentStorage: () => ({ readAgentAsset }),
}));
vi.mock("../../stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => null }),
}));
vi.mock("../../composables/useChatSettings", () => ({
  useChatSettings: () => ({ settings }),
}));
vi.mock("@/i18n", () => {
  const useScopedT = (prefix: string) => (key: string) => `${prefix}.${key}`;
  return {
    useScopedT,
    useI18n: () => ({
      t: (key: string) => key,
      locale: { value: "en-US" },
      useScopedT,
    }),
  };
});

const message: ChatMessageNode = {
  id: "message-1",
  parentId: null,
  childrenIds: [],
  role: "assistant",
  status: "complete",
  content: "Answer",
  timestamp: "2026-07-26T10:15:00.000Z",
  metadata: {
    modelDisplayName: "Example model",
  },
};

function mountMessage(fontSize = 1, node = message) {
  return mount(ChatMessage, {
    props: { message: node, fontSize },
    global: {
      stubs: {
        MessageContent: {
          name: "MessageContentStub",
          props: ["message", "resolveLibraryImage"],
          template: '<div data-testid="message-content" />',
        },
        MessageMenubar: true,
        BranchSwitcher: true,
      },
    },
  });
}

describe("ChatMessage UI preferences", () => {
  it("shows the model and timestamp when enabled and applies the font scale", () => {
    settings.uiPreferences.showModelInfo = true;
    settings.uiPreferences.showTimestamp = true;

    const wrapper = mountMessage(1.25);

    expect(wrapper.find(".model-info").text()).toBe("Example model");
    expect(
      wrapper.get('[data-testid="chat-message-timestamp"]').text()
    ).toContain("2026");
    expect(wrapper.attributes("style")).toContain(
      "--chat-message-font-scale: 1.25"
    );
  });

  it("hides optional model and timestamp metadata when their preferences are disabled", () => {
    settings.uiPreferences.showModelInfo = false;
    settings.uiPreferences.showTimestamp = false;

    const wrapper = mountMessage();

    expect(wrapper.find(".model-info").exists()).toBe(false);
    expect(
      wrapper.find('[data-testid="chat-message-timestamp"]').exists()
    ).toBe(false);
  });
});

describe("ChatMessage role library images", () => {
  const source = "aio-asset://bbbbbbbb/default/图";
  const asset = {
    id: "图",
    type: "image" as const,
    path: "assets/image.png",
    filename: "image.png",
    mimeType: "image/png",
  };
  const speaker: ChatAgent = {
    id: "agent-a",
    name: "Role A",
    shortId: "aaaaaaaa",
    profileId: "model-profile",
    modelId: "model",
    createdAt: "2026-07-26T10:15:00.000Z",
  };
  const owner: ChatAgent = {
    ...speaker,
    id: "agent-b",
    name: "Role B",
    shortId: "bbbbbbbb",
    assets: [asset],
  };

  beforeEach(() => {
    agents.splice(0, agents.length, owner);
    readAgentAsset.mockReset().mockResolvedValue([137, 80, 78, 71]);
  });

  async function resolveMessageImage(node: Partial<ChatMessageNode> = {}) {
    const wrapper = mountMessage(1, {
      ...message,
      content: `![图](${source})`,
      metadata: { agentId: speaker.id },
      ...node,
    });
    try {
      const resolve = wrapper
        .getComponent({ name: "MessageContentStub" })
        .props("resolveLibraryImage");
      return await resolve(source);
    } finally {
      wrapper.unmount();
    }
  }

  it("reads an installed role's image when the speaker enables all libraries", async () => {
    agents.push({
      ...speaker,
      toolCallConfig: {
        toolSettings: { "agent-assets": { allLibraries: true } },
      },
    });

    const blob = await resolveMessageImage();

    expect(blob?.type).toBe("image/png");
    expect(readAgentAsset).toHaveBeenCalledWith(owner.id, asset.path);
  });

  it("honors saved group grants when the speaker has no all-libraries setting", async () => {
    const restricted = {
      ...speaker,
      assetLibraries: [{ agentId: owner.id, groupIds: ["other"] }],
    };
    agents.push(restricted);

    expect(await resolveMessageImage()).toBeNull();
    expect(readAgentAsset).not.toHaveBeenCalled();

    restricted.assetLibraries[0].groupIds = ["default"];
    expect((await resolveMessageImage())?.type).toBe("image/png");
    expect(readAgentAsset).toHaveBeenCalledWith(owner.id, asset.path);
  });

  it("uses the authoring role's library access for a user-role greeting", async () => {
    agents.push({
      ...speaker,
      toolCallConfig: {
        toolSettings: { "agent-assets": { allLibraries: true } },
      },
    });

    expect(
      (
        await resolveMessageImage({
          role: "user",
          metadata: { agentId: speaker.id, isGreeting: true },
        })
      )?.type
    ).toBe("image/png");
    expect(readAgentAsset).toHaveBeenCalledWith(owner.id, asset.path);
  });
});
