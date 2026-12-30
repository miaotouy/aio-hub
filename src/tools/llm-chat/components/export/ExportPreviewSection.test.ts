// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import { expect, it, vi } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatSessionDetail } from "@/shared/chat/session";
import { Tokenizer } from "@/tools/rich-text-renderer/parser/Tokenizer";
import { tokenizerService } from "@/tools/rich-text-renderer/parser/tokenizerService";
import ExportPreviewSection from "./ExportPreviewSection.vue";

vi.mock("@/components/common/RichCodeEditor.vue", () => ({ default: {} }));
vi.mock("../message/MessageFileDialog.vue", () => ({ default: {} }));
vi.mock("@/tools/token-calculator/worker/calculator.proxy", () => ({
  calculatorProxy: { calculate: vi.fn() },
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => undefined }),
}));
vi.mock("../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: ref({ uiPreferences: { throttleEnabled: false } }),
  }),
}));
vi.mock("@/services/backend-sessions-client", () => ({
  backendSessionsClient: {
    workspaceFile: async (session: string, file: string) => ({
      path: `${session}/${file}`,
      size: 100,
    }),
  },
}));
vi.mock("@/platform/native/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://local/${path}`,
}));

it("renders workspace PNG and SVG from the current export session even when the Markdown stays identical", async () => {
  // jsdom has no Worker. Run the same tokenizer in process.
  const tokenizer = vi
    .spyOn(tokenizerService, "tokenize")
    .mockImplementation(async (text, options) =>
      new Tokenizer(options).tokenize(text)
    );
  const content =
    "![草图](workspace:concept.png)\n\n![画框](workspace:night-frame.svg)";
  const sessionDetail: ChatSessionDetail = {
    id: "first",
    updatedAt: new Date().toISOString(),
    rootNodeId: "reply",
    activeLeafId: "reply",
    history: [],
    historyIndex: -1,
    nodes: {
      reply: {
        id: "reply",
        parentId: null,
        childrenIds: [],
        role: "assistant",
        status: "complete",
        content: textMessageParts(content),
      },
    },
  };
  const wrapper = mount(ExportPreviewSection, {
    props: {
      content,
      format: "markdown",
      messages: [sessionDetail.nodes.reply],
      sessionDetail,
    },
  });
  const sources = () =>
    wrapper.findAll("img").map((img) => img.attributes("src"));
  try {
    await expect
      .poll(sources)
      .toEqual([
        "asset://local/first/concept.png",
        "asset://local/first/night-frame.svg",
      ]);
    await wrapper.setProps({
      sessionDetail: { ...sessionDetail, id: "second" },
    });
    await expect
      .poll(sources)
      .toEqual([
        "asset://local/second/concept.png",
        "asset://local/second/night-frame.svg",
      ]);
  } finally {
    wrapper.unmount();
    tokenizer.mockRestore();
  }
});
