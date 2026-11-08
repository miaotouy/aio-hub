// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { ref, defineComponent } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { useCanvasErrors } from "../useCanvasErrors";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  clear: vi.fn(),
  listeners: new Map<string, () => void>(),
  unlisten: vi.fn(),
}));
vi.mock("@/services/backend-canvas-runtime-client", () => ({
  backendCanvasRuntimeClient: { read: mocks.read, clear: mocks.clear },
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (name: string, cb: () => void) => {
    mocks.listeners.set(name, cb);
    return mocks.unlisten;
  },
}));
it("observes shared errors without a source window, isolates a late selection and clears only the displayed revision", async () => {
  let resolve!: (value: unknown) => void;
  mocks.read.mockImplementation(async (id: string) =>
    id === "a"
      ? new Promise((done) => {
          resolve = done;
        })
      : { revision: "b1", errors: [{ message: "b" }] }
  );
  const selected = ref("a");
  let runtime!: ReturnType<typeof useCanvasErrors>;
  const wrapper = mount(
    defineComponent({
      setup() {
        runtime = useCanvasErrors(() => selected.value);
        return () => null;
      },
    })
  );
  await flushPromises();
  selected.value = "b";
  await flushPromises();
  resolve({ revision: "a1", errors: [{ message: "a" }] });
  await flushPromises();
  expect(runtime.snapshot.value.errors[0].message).toBe("b");
  mocks.clear.mockRejectedValueOnce(new Error("new errors"));
  await runtime.clear();
  expect(mocks.clear).toHaveBeenCalledWith("b", "b1");
  expect(runtime.error.value).toBe("new errors");
  mocks.read.mockResolvedValue({ revision: "b2", errors: [] });
  mocks.listeners.get("canvas-runtime://changed")?.();
  await flushPromises();
  expect(runtime.snapshot.value).toEqual({ revision: "b2", errors: [] });
  expect(runtime.error.value).toBe("");
  wrapper.unmount();
  expect(mocks.unlisten).toHaveBeenCalledTimes(2);
});
