// @vitest-environment jsdom

// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import PlaygroundView from "../views/PlaygroundView.vue";

vi.mock("../stores/recallCollectionStore", () => ({
  useRecallCollectionStore: () => ({ config: {}, bases: [] }),
}));
vi.mock("../services/retrievalPipeline", () => ({
  listRetrievalModules: async () => [],
  listRetrievalPresets: async () => [],
}));
vi.mock("../components/SearchSlot.vue", () => ({
  default: {
    name: "SearchSlot",
    props: ["initialPresetId", "initialLimit"],
    template: "<div />",
  },
}));
vi.mock("../components/RecallResultDetailDialog.vue", () => ({
  default: { template: "<div />" },
}));

const storageKey = "recall:playground";

afterEach(() => localStorage.removeItem(storageKey));

async function restorePlayground(engineId: string) {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      selectedRecallIds: ["saved-collection"],
      globalQuery: "saved query",
      slots: [{ id: "saved-slot", engineId, config: { limit: 12 } }],
    })
  );
  const view = mount(PlaygroundView, {
    global: {
      stubs: { ElSelect: true, ElOption: true, ElInput: true, ElButton: true },
    },
  });
  try {
    await flushPromises();
    return {
      slots: view
        .findAllComponents({ name: "SearchSlot" })
        .map((slot) => [
          slot.props("initialPresetId"),
          slot.props("initialLimit"),
        ]),
      saved: JSON.parse(localStorage.getItem(storageKey)!),
    };
  } finally {
    view.unmount();
  }
}

it.each([
  ["keyword", "algorithmic", "comprehensive"],
  ["vector", "comprehensive", "algorithmic"],
  ["lens", "comprehensive", "algorithmic"],
  ["blender", "comprehensive", "algorithmic"],
  ["semantic", "comprehensive", "algorithmic"],
  ["associative", "comprehensive", "algorithmic"],
])(
  "restores the %s slot and writes both presets back",
  async (engineId, presetId, otherPresetId) => {
    const { slots, saved } = await restorePlayground(engineId);

    expect(slots).toEqual([
      [presetId, 12],
      [otherPresetId, 12],
    ]);
    expect(saved).toEqual({
      selectedRecallIds: ["saved-collection"],
      globalQuery: "saved query",
      slots: [
        { id: "saved-slot", presetId, limit: 12 },
        { id: expect.any(String), presetId: otherPresetId, limit: 12 },
      ],
    });
  }
);

it.each(["custom-engine", "constructor"])(
  "restores the default slots when %s is the only saved engine",
  async (engineId) => {
    const { slots, saved } = await restorePlayground(engineId);

    expect(slots).toEqual([
      ["algorithmic", 6],
      ["comprehensive", 6],
    ]);
    expect(saved.slots).toEqual([
      { id: expect.any(String), presetId: "algorithmic", limit: 6 },
      { id: expect.any(String), presetId: "comprehensive", limit: 6 },
    ]);
  }
);
