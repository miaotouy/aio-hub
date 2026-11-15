// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";
const backend = vi.hoisted(() => ({
  metadata: vi.fn(),
  state: vi.fn(),
  path: vi.fn(),
}));
vi.mock("@/platform/native/events", () => ({ listen: async () => () => {} }));
vi.mock("../stores/canvasStore", () => ({
  useCanvasStore: () => ({ getDirtyFiles: () => new Set(), activeFile: "" }),
}));
vi.mock("../composables/useCanvasStorage", () => ({
  useCanvasStorage: () => ({
    readCanvasMetadata: backend.metadata,
    getCanvasBasePath: backend.path,
  }),
}));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: { state: backend.state },
}));
vi.mock("../composables/useCanvasPreview", () => ({
  useCanvasPreview: (options: any) => {
    const previewSrcdoc = ref("");
    const refreshPreview = () => {
      if (options.basePath() && options.previewRevision())
        previewSrcdoc.value = options.previewOverrides()["index.html"];
    };
    return {
      previewSrc: ref(""),
      previewSessionId: ref(""),
      previewSrcdoc,
      isRefreshing: ref(false),
      consoleMessages: ref([]),
      refreshPreview,
      forceRefresh: refreshPreview,
    };
  },
}));
import CanvasWindow from "../components/window/CanvasWindow.vue";
const metadata = { name: "Recovered canvas", fileCount: 1 };
const state = {
  metadata,
  revision: "revision-1",
  preview: { "index.html": "<h1>Recovered content</h1>" },
};
beforeEach(() => {
  backend.metadata.mockReset();
  backend.state.mockReset();
  backend.path.mockReset();
  backend.path.mockResolvedValue("/canvases/project");
});
it.each(["metadata", "metadata-and-files"])(
  "retries %s initialization and restores the title, file count and preview without reloading",
  async (failure) => {
    backend.metadata
      .mockRejectedValueOnce(new Error("RUNTIME_STOPPED"))
      .mockResolvedValue(metadata);
    if (failure === "metadata-and-files")
      backend.state.mockRejectedValueOnce(new Error("RUNTIME_STOPPED"));
    backend.state.mockResolvedValue(state);
    const wrapper = mount(CanvasWindow, {
      attrs: { "canvas-id": "canvas" },
      global: {
        stubs: {
          ElButton: {
            template: `<button @click="$emit('click')"><slot /></button>`,
          },
          CanvasTitleBar: {
            props: ["title"],
            template: "<h1>{{ title }}</h1>",
          },
          CanvasStatusBar: {
            props: ["fileCount"],
            template: '<span class="file-count">{{ fileCount }}</span>',
          },
          CanvasPreviewPane: {
            props: ["previewSrcdoc"],
            template: '<div class="preview">{{ previewSrcdoc }}</div>',
          },
        },
      },
    });
    try {
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toContain("RUNTIME_STOPPED");
      await wrapper.get('[role="alert"] button').trigger("click");
      await flushPromises();
      expect(wrapper.get("h1").text()).toBe(metadata.name);
      expect(wrapper.get(".file-count").text()).toBe("1");
      expect(wrapper.get(".preview").text()).toBe(state.preview["index.html"]);
      expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  }
);
