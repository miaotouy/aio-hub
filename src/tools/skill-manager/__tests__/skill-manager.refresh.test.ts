// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => {
  const store = {
    config: {
      externalScanEnabled: true,
      externalScanPaths: [{ id: "path", path: "/fixture", enabled: true }],
    },
    manifests: [{ name: "saved" }],
    bundles: [{ name: "saved-bundle" }],
    scanStatus: "ready",
    loadConfig: vi.fn(async () => {}),
    setScanStatus(status: string) {
      this.scanStatus = status;
    },
    setManifests(manifests: Array<{ name: string }>) {
      this.manifests = manifests;
    },
  };
  return { store, error: vi.fn(), scan: vi.fn(), bundles: vi.fn() };
});
vi.mock("../stores/skillManagerStore", () => ({
  useSkillManagerStore: () => fixture.store,
}));
vi.mock("../services/SkillLoader", () => ({
  skillLoader: { scanAll: fixture.scan, getInstalledBundles: fixture.bundles },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: fixture.error }),
}));
import { useSkillManager } from "../composables/useSkillManager";
it("keeps the last complete catalog on refresh/configuration failures and publishes a successful retry together", async () => {
  const { refresh } = useSkillManager();
  fixture.scan.mockResolvedValue([{ name: "new" }]);
  fixture.bundles.mockRejectedValueOnce(new Error("catalog unavailable"));
  expect(await refresh()).toBe(false);
  expect(fixture.store).toMatchObject({
    manifests: [{ name: "saved" }],
    bundles: [{ name: "saved-bundle" }],
    scanStatus: "error",
  });
  fixture.store.loadConfig.mockRejectedValueOnce(
    new Error("configuration unavailable")
  );
  expect(await refresh()).toBe(false);
  expect(fixture.store.scanStatus).toBe("error");
  fixture.bundles.mockResolvedValue([{ name: "new-bundle" }]);
  expect(await refresh()).toBe(true);
  expect(fixture.store).toMatchObject({
    manifests: [{ name: "new" }],
    bundles: [{ name: "new-bundle" }],
    scanStatus: "ready",
  });
  expect(fixture.scan).toHaveBeenLastCalledWith(
    fixture.store.config.externalScanPaths
  );
  expect(fixture.error).toHaveBeenCalledTimes(2);
});
