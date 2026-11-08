// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { defineComponent, ref } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { useCanvasStateConsumer } from "../useCanvasStateConsumer";
const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  unlisten: vi.fn(),
  changed: undefined as undefined | (() => void),
}));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: { state: mocks.state },
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (_: string, changed: () => void) => {
    mocks.changed = changed;
    return mocks.unlisten;
  },
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("subscribes before reading and drops a late canvas response; notifications refresh without a source window", async () => {
  const stale = deferred<{ preview: object }>();
  const selected = ref("first");
  mocks.state.mockImplementation(async (id: string) =>
    id === "first"
      ? stale.promise
      : {
          preview: { "index.html": id },
          revision: id,
          metadata: { entryFile: id + ".html" },
        }
  );
  let consumer!: ReturnType<typeof useCanvasStateConsumer>;
  const wrapper = mount(
    defineComponent({
      setup() {
        consumer = useCanvasStateConsumer(() => selected.value);
        return () => null;
      },
    })
  );
  await flushPromises();
  expect(mocks.changed).toBeTypeOf("function");
  selected.value = "second";
  await flushPromises();
  expect(consumer.previewOverrides.value).toEqual({ "index.html": "second" });
  stale.resolve({ preview: { "index.html": "stale" } });
  await flushPromises();
  expect(consumer.previewOverrides.value).toEqual({ "index.html": "second" });
  expect(consumer.previewRevision.value).toBe("second");
  expect(consumer.previewEntryFile.value).toBe("second.html");
  mocks.state.mockResolvedValue({ preview: { "style.css": "body{}" } });
  mocks.changed?.();
  await flushPromises();
  expect(consumer.previewOverrides.value).toEqual({ "style.css": "body{}" });
  wrapper.unmount();
  expect(mocks.unlisten).toHaveBeenCalledOnce();
});
