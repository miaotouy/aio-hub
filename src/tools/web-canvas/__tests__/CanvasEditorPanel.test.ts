// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import type { CanvasFileSnapshot } from "@/shared/canvas/files";
import CanvasEditorPanel from "../components/workbench/CanvasEditorPanel.vue";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: {
    state: async () => ({
      metadata: { entryFile: "index.html" },
      files: [],
      candidates: [],
    }),
    read: mocks.read,
    save: mocks.save,
  },
}));
vi.mock("../stores/canvasStore", () => ({
  useCanvasStore: () => ({ getDirtyFiles: () => new Set() }),
}));
vi.mock("../composables/useCanvasTabStrip", async () => {
  const { ref } = await import("vue");
  return { useCanvasTabStrip: () => ({ strip: ref(null) }) };
});
vi.mock("../components/editor/CanvasMonacoEditor.vue", () => ({
  default: {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: `<textarea :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
}));
vi.mock("../components/editor/MonacoModelManager", () => ({
  monacoModelManager: { disposeCanvasModels: vi.fn() },
}));

it.each([
  { decision: "confirm", delay: 100 },
  { decision: "confirm", delay: 850 },
  { decision: "cancel", delay: 850 },
])(
  "pauses autosave before $decision after $delay ms",
  async ({ decision, delay }) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let saved: CanvasFileSnapshot = {
      canvasId: "project",
      path: "index.html",
      revision: "original",
      content: "saved content",
    };
    mocks.read.mockImplementation(async () => saved);
    mocks.save
      .mockReset()
      .mockImplementation(async (file: CanvasFileSnapshot, content: string) => {
        expect(file.revision).toBe(saved.revision);
        saved = { ...file, content, revision: "updated" };
        return { file: saved };
      });
    let confirm!: () => void;
    let cancel!: () => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          confirm = resolve;
          cancel = () => reject("cancel");
        })
    );
    const wrapper = mount(CanvasEditorPanel, {
      props: { canvasId: "project", active: true, code: true, fileChange: 0 },
      global: {
        stubs: {
          CanvasFileTree: true,
          ElButton: {
            props: ["disabled"],
            template: '<button :disabled="disabled"><slot /></button>',
          },
          ElDialog: true,
        },
      },
    });
    const editor = () => wrapper.get<HTMLTextAreaElement>("textarea");
    try {
      await vi.waitFor(editor);
      await editor().setValue("local draft");
      await vi.advanceTimersByTimeAsync(20);
      await wrapper
        .findAll(".file-save-bar button")
        .find((button) => button.text() === "重新加载")!
        .trigger("click");
      await vi.advanceTimersByTimeAsync(delay);
      expect(editor().element.value).toBe("local draft");
      expect(saved.content).toBe("saved content");
      expect(mocks.save).not.toHaveBeenCalled();

      (decision === "confirm" ? confirm : cancel)();
      await flushPromises();
      await vi.advanceTimersByTimeAsync(700);
      const expected = decision === "confirm" ? "saved content" : "local draft";
      expect(editor().element.value).toBe(expected);
      expect(saved.content).toBe(expected);
      expect(mocks.save).toHaveBeenCalledTimes(decision === "confirm" ? 0 : 1);

      await editor().setValue("next edit");
      await vi.advanceTimersByTimeAsync(700);
      expect(saved.content).toBe("next edit");
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  }
);
