// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref, Teleport } from "vue";
import { provideRendererReadingInteraction } from "@/tools/rich-text-renderer/composables/useRendererDisplay";
import {
  provideMessageReadingArea,
  useMessageBodyPresence,
  useMessageToolbarPresence,
} from "../useMessageReadingArea";

it("keeps teleported actions available after moving to the visible outer footer", async () => {
  const viewport = ref<HTMLElement | null>(null);
  const rows = ref<HTMLElement | null>(null);
  const destination = ref<HTMLElement | null>(null);
  const footer = ref<HTMLElement | null>(null);
  let refresh!: () => void;
  const Actions = defineComponent({
    setup() {
      const { toolbarAnchor, showToolbar } = useMessageToolbarPresence();
      return () =>
        h(
          Teleport,
          { to: destination.value ?? document.body },
          h(
            "div",
            { ref: toolbarAnchor },
            showToolbar.value ? [h("button", "Stop")] : []
          )
        );
    },
  });
  const wrapper = mount(
    defineComponent({
      setup() {
        refresh = provideMessageReadingArea({
          viewport,
          rows,
          active: ref(true),
        }).refresh;
        return () =>
          h(
            "div",
            { ref: viewport },
            h("div", { ref: rows }, [
              h("div", { class: "message-slot" }),
              h("div", { class: "message-slot" }, [
                h("div", { ref: footer }),
                h(Actions),
              ]),
            ])
          );
      },
    }),
    { attachTo: document.body }
  );
  try {
    viewport.value!.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500);
    await nextTick();
    destination.value = footer.value;
    await nextTick();
    refresh();
    await vi.waitFor(() =>
      expect(footer.value!.querySelector("button")).not.toBeNull()
    );
  } finally {
    wrapper.unmount();
  }
});

it("loads history only when entered or selected, and leaves visited bodies mounted", async () => {
  const viewport = ref<HTMLElement | null>(null);
  const rows = ref<HTMLElement | null>(null);
  const active = ref(true);
  const labels = ["first", "middle", "latest"];
  let offset = 0;
  let refresh!: () => void;
  const Row = defineComponent({
    props: { label: { type: String, required: true } },
    setup(props) {
      const anchor = ref<HTMLElement | null>(null);
      const show = useMessageBodyPresence(anchor, () => false);
      return () =>
        h("div", { class: "message-slot" }, [
          h("div", { ref: anchor }, show.value ? props.label : undefined),
        ]);
    },
  });
  const wrapper = mount(
    defineComponent({
      setup() {
        const { range } = provideRendererReadingInteraction(active, viewport);
        refresh = provideMessageReadingArea({
          viewport,
          rows,
          active,
          selection: range,
        }).refresh;
        return () =>
          h("section", [
            h("p", "Unrelated selection"),
            h("div", { ref: viewport }, [
              h(
                "div",
                { ref: rows },
                labels.map((label) => h(Row, { label }))
              ),
            ]),
          ]);
      },
    }),
    { attachTo: document.body }
  );
  const selection = document.getSelection()!;
  const range = document.createRange();
  const pick = (target: Node) => {
    range.selectNode(target);
    if (!selection.rangeCount) selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  try {
    viewport.value!.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500);
    const [first, middle, latest] = [...rows.value!.children];
    for (const [index, row] of [first, middle, latest].entries())
      row.getBoundingClientRect = () =>
        new DOMRect(0, (index - 2) * 1100 + offset, 500, 100);
    await vi.waitFor(() => expect(latest.textContent).toBe("latest"));
    expect(first.textContent).toBe("");

    pick(middle);
    await vi.waitFor(() => expect(middle.textContent).toBe("middle"));
    expect(first.textContent).toBe("");
    expect(selection.toString()).toBe("middle");

    pick(wrapper.get("p").element);
    await new Promise(requestAnimationFrame);
    expect(first.textContent).toBe("");
    expect(middle.textContent).toBe("middle");

    offset = 2200;
    refresh();
    await vi.waitFor(() => expect(first.textContent).toBe("first"));
    offset = 0;
    refresh();
    await new Promise(requestAnimationFrame);
    expect(first.textContent).toBe("first");
  } finally {
    selection.removeAllRanges();
    wrapper.unmount();
  }
});
