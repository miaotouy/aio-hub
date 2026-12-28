// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus, { ElOption, ElSelect } from "element-plus";
import { expect, it, vi } from "vitest";
import { parseRecallPlaceholder } from "@/shared/chat/retrieval/recall-placeholder";
import RecallPlaceholderEditor from "./RecallPlaceholderEditor.vue";

const notesId = "f7f0e1c6-a767-4a0c-a990-70022922198b";
const tasksId = "f70546ba-bd98-4cbb-95db-c50dccd8a326";
const manualId = "6045099a-604d-402c-9ff7-54bee82baf42";

vi.mock("@/tools/recall/stores/recallCollectionStore", () => ({
  useRecallCollectionStore: () => ({
    bases: [
      { id: "notes", name: "Notes", entryCount: 1 },
      { id: "tasks", name: "Tasks", entryCount: 1 },
    ],
    globalStats: { allDiscoveredTags: [] },
  }),
}));
vi.mock("@/tools/recall/services/api", () => ({
  loadBaseMeta: async (id: string) => ({
    entries: [
      { id: id === "notes" ? notesId : tasksId, key: id, enabled: true },
    ],
  }),
}));

function mountEditor(value?: string) {
  return mount(RecallPlaceholderEditor, {
    props: { value },
    global: { plugins: [ElementPlus] },
  });
}

async function selectOption(
  editor: ReturnType<typeof mountEditor>,
  index: number,
  value: string
) {
  const select = editor.findAllComponents(ElSelect)[index];
  await select.get(".el-select__wrapper").trigger("click");
  const option = select
    .findAllComponents(ElOption)
    .find((item) => item.props("value") === value);
  await option!.trigger("click");
  await flushPromises();
}

it("only inserts complete placeholders after changing the trigger mode", async () => {
  const editor = mountEditor();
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

it("changes the shared collection and clears selected and manual IDs", async () => {
  const editor = mountEditor();
  const insert = editor.get(".actions button.el-button--primary");
  try {
    await selectOption(editor, 1, "static");
    await selectOption(editor, 2, "notes");
    await selectOption(editor, 3, notesId);
    await editor.get("textarea").setValue(manualId);
    await insert.trigger("click");

    await selectOption(editor, 0, "tasks");
    await insert.trigger("click");
    expect(editor.emitted("insert")).toHaveLength(1);
    await selectOption(editor, 3, tasksId);
    await insert.trigger("click");

    expect(
      editor
        .emitted<[string]>("insert")
        ?.map(([raw]) => parseRecallPlaceholder(raw, 0))
    ).toMatchObject([
      { collection: "notes", when: "static", entries: [notesId, manualId] },
      { collection: "tasks", when: "static", entries: [tasksId] },
    ]);
  } finally {
    editor.unmount();
  }
});

it("shows and preserves the selected collection and entries when editing", async () => {
  const raw = `【recall::collection=notes::when=static::entries=${notesId}】`;
  const editor = mountEditor(raw);
  try {
    await flushPromises();
    const selects = editor.findAllComponents(ElSelect);
    expect(selects[2].props("modelValue")).toBe("notes");
    expect(selects[3].props("modelValue")).toEqual([notesId]);
    await editor.get(".actions button.el-button--primary").trigger("click");
    expect(editor.emitted("insert")).toEqual([[raw]]);
  } finally {
    editor.unmount();
  }
});

it("keeps an edited result limit of 100", async () => {
  const editor = mountEditor("【recall::limit=51::when=always】");
  try {
    const limit = editor.get('input[type="number"]');
    await limit.setValue("100");
    await limit.trigger("change");
    await editor.get(".actions button.el-button--primary").trigger("click");
    const [[raw]] = editor.emitted<[string]>("insert") ?? [];
    expect(parseRecallPlaceholder(raw, 0).limit).toBe(100);
  } finally {
    editor.unmount();
  }
});
