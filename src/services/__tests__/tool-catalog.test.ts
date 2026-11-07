import { computed } from "vue";
import { describe, expect, it, vi } from "vitest";
import { createToolCatalogClient } from "../tool-catalog";
import type { ToolDescriptor } from "@/shared/runtime/tools";
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: { list: vi.fn() },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: vi.fn() }),
}));
const tool: ToolDescriptor = {
  id: "test",
  name: "Test",
  enabled: true,
  dependencies: [],
  hasContext: false,
  methods: [],
};
describe("backend catalog projection", () => {
  it("coalesces reads and reactively publishes readiness, without letting a view listener break refresh", async () => {
    const load = vi.fn(async () => [structuredClone(tool)]);
    const catalog = createToolCatalogClient(load);
    const ready = computed(() => catalog.isReady());
    const notified = vi.fn();
    catalog.subscribe(() => {
      throw new Error("view disposed");
    });
    const unsubscribe = catalog.subscribe(notified);
    expect(ready.value).toBe(false);
    const first = catalog.refresh();
    expect(catalog.refresh()).toBe(first);
    await first;
    expect(load).toHaveBeenCalledTimes(1);
    expect(ready.value).toBe(true);
    expect(catalog.get("test")).toEqual(tool);
    expect(notified).toHaveBeenCalledTimes(1);
    expect(catalog.error.value).toBeUndefined();
    unsubscribe();
    await catalog.refresh();
    expect(notified).toHaveBeenCalledTimes(1);
  });
  it("retains the last successful projection through disconnect and replaces it on retry", async () => {
    let failing = false;
    let enabled = true;
    const catalog = createToolCatalogClient(async () => {
      if (failing) throw new Error("disconnected");
      return [{ ...tool, enabled }];
    });
    await catalog.refresh();
    const version = catalog.version();
    failing = true;
    await expect(catalog.refresh()).rejects.toThrow("disconnected");
    expect(catalog.get("test")?.enabled).toBe(true);
    expect(catalog.error.value).toBe("disconnected");
    expect(catalog.version()).toBe(version);
    failing = false;
    enabled = false;
    await catalog.refresh();
    expect(catalog.get("test")?.enabled).toBe(false);
    expect(catalog.version()).toBeGreaterThan(version);
    expect(catalog.error.value).toBeUndefined();
  });
});
