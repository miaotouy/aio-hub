// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ElementPlus, { ElInputNumber, ElOption, ElSelect } from "element-plus";
import { reactive } from "vue";
import { expect, it, vi } from "vitest";
import type { RecallBinding } from "@/shared/agents/types";
import type { RecallCollectionMeta } from "@/shared/recall/types/recall-collection";
import { loadBaseMeta } from "@/tools/recall/services/api";
import RecallBindingItem from "./RecallBindingItem.vue";

vi.mock("@/tools/recall/services/api", () => ({ loadBaseMeta: vi.fn() }));

function fixture(initial: Pick<RecallBinding, "when" | "whenParams">) {
  const binding = reactive<RecallBinding>({
    recallId: "collection:notes",
    recallName: "Notes",
    enabled: true,
    ...initial,
  });
  const item = mount(RecallBindingItem, {
    props: { binding, expanded: true, presetSummaries: [] },
    global: { plugins: [ElementPlus] },
  });
  return { item, binding };
}

async function chooseOption(
  select: Pick<VueWrapper, "get" | "findAllComponents">,
  value: string
) {
  if (select.get('[role="combobox"]').attributes("aria-expanded") !== "true") {
    await select.get(".el-select__wrapper").trigger("click");
  }
  const option = select
    .findAllComponents(ElOption)
    .find((option) => option.props("value") === value);
  if (!option) throw new Error(`Missing select option: ${value}`);
  await option.trigger("click");
}

it("updates the role draft immediately on mode change without carrying over the preceding mode's parameters", async () => {
  const { item, binding } = fixture({
    when: "gate",
    whenParams: ["12"],
  });
  const chooseMode = (value: string) =>
    chooseOption(item.getComponent(ElSelect), value);
  try {
    await chooseMode("turn");
    expect(binding).toMatchObject({ when: "turn", whenParams: ["1"] });
    await chooseMode("static");
    expect(binding).toMatchObject({ when: "static", whenParams: undefined });
    await item.get('input[type="radio"][value="all"]').setValue(true);
    expect(binding).toMatchObject({ when: "static", whenParams: ["all"] });
    await chooseMode("gate");
    expect(binding).toMatchObject({ when: "gate", whenParams: undefined });
    await chooseMode("always");
    expect(binding).toMatchObject({ when: "always", whenParams: undefined });
  } finally {
    item.unmount();
  }
});

it("records the selected enabled entry IDs and pauses static injection when they are cleared", async () => {
  const meta: RecallCollectionMeta = {
    id: "collection:notes",
    name: "Notes",
    description: null,
    createdAt: 0,
    updatedAt: 0,
    vectorization: {
      isIndexed: false,
      lastIndexedAt: null,
      modelId: "",
      provider: "",
      dimension: 0,
    },
    entries: ["one", "two", "disabled"].map((id) => ({
      id,
      key: id,
      summary: "",
      tags: [],
      priority: 0,
      enabled: id !== "disabled",
      updatedAt: 0,
      vectorStatus: "none",
      vectorizedModels: [],
    })),
  };
  vi.mocked(loadBaseMeta).mockResolvedValueOnce(meta);
  const { item, binding } = fixture({ when: "static" });
  try {
    await item.get('input[type="radio"][value="entries"]').setValue(true);
    expect(binding).toMatchObject({ when: "static", whenParams: [] });
    await flushPromises();
    const entryPicker = item
      .findAllComponents(ElSelect)
      .find((select) => select.props("multiple"))!;
    expect(
      entryPicker
        .findAllComponents(ElOption)
        .map((option) => option.props("value"))
    ).toEqual(["one", "two"]);
    await chooseOption(entryPicker, "one");
    await chooseOption(entryPicker, "two");
    expect(binding).toMatchObject({
      when: "static",
      whenParams: ["one", "two"],
    });
    await chooseOption(entryPicker, "one");
    await chooseOption(entryPicker, "two");
    expect(binding).toMatchObject({ when: "static", whenParams: [] });
  } finally {
    item.unmount();
  }
});

it("uses the default interval for a legacy value with a numeric prefix", () => {
  const { item } = fixture({ when: "turn", whenParams: ["3D"] });
  try {
    expect(item.getComponent(ElInputNumber).props("modelValue")).toBe(1);
  } finally {
    item.unmount();
  }
});
