// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { defineComponent, h, ref, nextTick } from "vue";
import { expect, it } from "vitest";
import NativeDailyNoteCard from "../NativeDailyNoteCard.vue";
import NativeToolProgress from "../NativeToolProgress.vue";
import { provideMessageReadingState } from "../../../composables/ui/useMessageReadingState";
import type { ChatMessageNode } from "@/shared/chat/types/message";

it("retains the first line and independent manual choices through a receipt and row recycling", async () => {
  const writing = ref(true);
  const epoch = ref(0);
  const view = mount(
    defineComponent({
      setup() {
        provideMessageReadingState(ref("session"));
        return () =>
          h(
            "div",
            { key: epoch.value },
            [0, 1, 2].map((i) =>
              h(NativeDailyNoteCard, {
                nodeId: `assistant:stream:${i}`,
                toolId: "vcp:DailyNote",
                methodName: "create",
                status: "",
                raw: '{"Content":"first line"}',
                streaming: writing.value,
                defaultCollapsed: !writing.value,
              })
            )
          );
      },
    })
  );
  const body = view.findAll(".record-paper")[0];
  Object.defineProperties(body.element, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 400 },
  });
  body.element.scrollTop = 0;
  await body.trigger("scroll");
  await view.findAll("button")[1].trigger("click");
  epoch.value++;
  await nextTick();
  const open = () =>
    view.findAll("button").map((b) => b.attributes("aria-expanded"));
  expect(open()).toEqual(["true", "false", "true"]);
  writing.value = false;
  await nextTick();
  expect(open()).toEqual(["true", "false", "false"]);
  expect(view.get(".record-paper").element.scrollTop).toBe(0);
  view.unmount();
});

it("keeps per-method disclosure and reader choices separate from automatic turn expansion", async () => {
  const epoch = ref(0);
  const msg: ChatMessageNode = {
    id: "a",
    role: "assistant",
    status: "generating",
    parentId: null,
    childrenIds: [],
    content: [],
  };
  const calls = ["read", "write"].map((methodName, index) => ({
    index,
    methodName,
    toolId: "files",
    name: "same label",
    text: methodName,
    length: methodName.length,
  }));
  const view = mount(
    defineComponent({
      setup() {
        const { openDetails } = provideMessageReadingState(ref("session"));
        return () =>
          h("div", { "data-reading": openDetails.has("a") }, [
            h(NativeToolProgress, {
              key: epoch.value,
              message: msg,
              preview: { nodeId: "a", calls },
              toolDisplay: {
                agent: {
                  tools: {
                    files: { mode: "collapsed", methods: { read: "expanded" } },
                  },
                },
              },
            }),
          ]);
      },
    })
  );
  expect(view.findAll("pre").map((row) => row.text())).toEqual(["read"]);
  expect(view.attributes("data-reading")).toBe("false");
  const buttons = view.findAll(".argument-heading button[aria-expanded]");
  await buttons[0].trigger("click");
  await buttons[1].trigger("click");
  epoch.value++;
  await nextTick();
  expect(view.findAll("pre").map((row) => row.text())).toEqual(["write"]);
  expect(view.attributes("data-reading")).toBe("true");
  await view.get(".native-summary").trigger("click");
  expect(view.attributes("data-reading")).toBe("false");
  view.unmount();
});
