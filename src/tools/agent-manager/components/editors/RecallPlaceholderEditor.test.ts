// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import ElementPlus, { ElOption } from "element-plus";
import { expect, it, vi } from "vitest";
import { parseRecallPlaceholder } from "@/shared/chat/retrieval/recall-placeholder";
import RecallPlaceholderEditor from "./RecallPlaceholderEditor.vue";

vi.mock("@/tools/recall/stores/recallCollectionStore", () => ({
  useRecallCollectionStore: () => ({
    bases: [{ id: "notes", name: "Notes" }],
    globalStats: { allDiscoveredTags: [] },
  }),
}));
vi.mock("@/tools/recall/services/api", () => ({ loadBaseMeta: vi.fn() }));

it("only inserts complete placeholders after changing the trigger mode", async () => {
  const editor = mount(RecallPlaceholderEditor, {
    global: { plugins: [ElementPlus] },
  });
  const insert = editor.get(".actions button.el-button--primary");
  const choose = async (mode: string) => {
    await editor
      .get('.el-select__wrapper:has([aria-label="激活模式"])')
      .trigger("click");
    const option = editor
      .findAllComponents(ElOption)
      .find((item) => item.props("value") === mode);
    await option!.trigger("click");
    await insert.trigger("click");
  };
  try {
    await choose("gate");
    await choose("static");
    expect(editor.emitted("insert")).toBeUndefined();
    await editor.get('input[type="radio"][value="all"]').setValue(true);
    await insert.trigger("click");
    await choose("turn");
    await choose("static");
    const inserted = editor.emitted<[string]>("insert") ?? [];
    expect(
      inserted.map(([text]) => parseRecallPlaceholder(text, 0))
    ).toMatchObject([
      { when: "static", entries: ["all"] },
      { when: "turn", everyTurns: 1 },
    ]);
  } finally {
    editor.unmount();
  }
});
