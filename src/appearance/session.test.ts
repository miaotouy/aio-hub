// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import {
  provideMessageAvatar,
  useAppearanceAvatar,
  useMessageAvatar,
} from "./avatar";
import { compileAppearance, emptyBook } from "./compile";
import { provideAppearance, useAppearanceInteractions } from "./session";

vi.mock("@/composables/useTheme", () => ({
  useTheme: () => ({ isDark: ref(false) }),
}));
vi.mock("@/tools/agent-manager/composables/useAgentAssetContext", () => ({
  useLibraryCatalogCache: () => ({ revision: ref(0) }),
}));
vi.mock("@/tools/agent-manager/utils/agentAssetUtils", () => ({
  getCachedAppDataDir: () => "test",
}));

it("keeps local CSS interaction states in their own viewport and clears stale states", async () => {
  const readingHistory = ref(false);
  const draft = ref("");
  const inputVisible = ref(true);
  const Input = defineComponent({
    setup() {
      useAppearanceInteractions({ hasDraft: () => !!draft.value.trim() });
      return () => h("div");
    },
  });
  const Transcript = defineComponent({
    setup() {
      useAppearanceInteractions({ readingHistory: () => readingHistory.value });
      return () => h("div");
    },
  });
  const View = defineComponent({
    props: { preview: Boolean },
    setup(props) {
      const session = provideAppearance({
        ir: computed(() => compileAppearance(emptyBook(), [])),
        agent: () => undefined,
        activity: () => "tool",
        interactions: () => (props.preview ? ["waitingApproval"] : []),
        detached: false,
      });
      return () =>
        h(
          "section",
          session.attrs.value,
          props.preview ? [] : [h(Transcript), inputVisible.value && h(Input)]
        );
    },
  });
  const app = mount({
    render: () => h("main", [h(View), h(View, { preview: true })]),
  });
  try {
    const [live, preview] = app.findAll("section");
    readingHistory.value = true;
    draft.value = "记一条笔记";
    await nextTick();

    expect(live.attributes()).toMatchObject({
      "data-activity": "tool",
      "data-has-draft": "true",
      "data-reading-history": "true",
    });
    expect(preview.attributes("data-waiting-approval")).toBe("true");
    expect(preview.attributes("data-has-draft")).toBeUndefined();
    expect(preview.attributes("data-reading-history")).toBeUndefined();

    readingHistory.value = false;
    await nextTick();
    expect(live.attributes("data-reading-history")).toBeUndefined();
    expect(live.attributes("data-has-draft")).toBe("true");
    inputVisible.value = false;
    await nextTick();
    expect(live.attributes("data-has-draft")).toBeUndefined();
  } finally {
    app.unmount();
  }
});

it("keeps the session avatar while the active group changes and discards late images", async () => {
  const actor = {
    id: "reply",
    role: "assistant",
    metadata: { agentId: "owner" },
  } as ChatMessageNode;
  const members = [actor, { ...actor, id: "continuation" }];
  const active = ref<string | undefined>("reply");
  const waiting = ref(false);
  const pending = new Map<string, HTMLImageElement>();
  const requests = vi
    .spyOn(HTMLImageElement.prototype, "src", "set")
    .mockImplementation(function (this: HTMLImageElement, url) {
      pending.set(url, this);
    });
  async function finish(url: string, event = "load") {
    await nextTick();
    const image = pending.get(url);
    expect(image, `Expected a request for ${url}`).toBeDefined();
    pending.delete(url);
    image!.dispatchEvent(new Event(event));
    await nextTick();
  }
  const Avatar = defineComponent({
    setup() {
      const url = useMessageAvatar(() => actor);
      return () => h("span", url.value ?? "original");
    },
  });
  const Row = defineComponent({
    setup() {
      const topbar = useAppearanceAvatar("topbar");
      provideMessageAvatar(() => ({ id: actor.id, actor, members }));
      return () => [h("header", topbar.value), h(Avatar)];
    },
  });
  const app = mount({
    setup() {
      provideAppearance({
        ir: computed(() =>
          compileAppearance(emptyBook(), [], {
            activeId: "test",
            profiles: [
              {
                id: "test",
                name: "test",
                layers: [],
                avatars: {
                  topbar: { tool: "header" },
                  message: { tool: "work", waitingApproval: "check" },
                },
              },
            ],
          })
        ),
        previewImages: {
          header: "header.png",
          work: "tool.png",
          check: "approval.png",
        },
        agent: () => ({ id: "owner", name: "test" }),
        generationNode: () => active.value,
        activity: () => "tool",
        interactions: () => (waiting.value ? ["waitingApproval"] : []),
        detached: false,
      });
      return () => h(Row);
    },
  });
  try {
    const message = () => app.get("span").text();
    await finish("header.png");
    expect(app.get("header").text()).toBe("header.png");
    expect(message()).toBe("original");
    await finish("tool.png");
    expect(message()).toBe("tool.png");
    active.value = "continuation";
    await nextTick();
    expect(message()).toBe("tool.png");
    waiting.value = true;
    await finish("approval.png", "error");
    expect(message()).toBe("original");
    waiting.value = false;
    await nextTick();
    active.value = "other-branch";
    await finish("tool.png");
    expect(message()).toBe("original");
    expect(app.get("header").text()).toBe("header.png");
    active.value = "reply";
    await finish("tool.png");
    expect(message()).toBe("tool.png");
    active.value = undefined;
    await nextTick();
    expect(message()).toBe("original");
  } finally {
    app.unmount();
    requests.mockRestore();
  }
});
