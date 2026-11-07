// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  ensureBaseline: vi.fn(),
  loadAgents: vi.fn(),
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  backendSubAgentsClient: { ensureBaseline: mocks.ensureBaseline },
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ loadAgents: mocks.loadAgents }),
}));
import { SubAgentBaselineService } from "../subAgentBaselineService";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.ensureBaseline.mockResolvedValue(null);
  mocks.loadAgents.mockResolvedValue(true);
});
it("shares pending materialization and refreshes saved agents after backend acceptance, allowing a later restore", async () => {
  let finish!: () => void;
  mocks.ensureBaseline.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  const service = new SubAgentBaselineService();
  const first = service.ensureBaselineMaterialized();
  const second = service.ensureBaselineMaterialized();
  expect(first).toBe(second);
  expect(mocks.loadAgents).not.toHaveBeenCalled();
  finish();
  await first;
  expect(mocks.ensureBaseline).toHaveBeenCalledTimes(1);
  expect(mocks.loadAgents).toHaveBeenCalledTimes(1);
  await service.ensureBaselineMaterialized();
  expect(mocks.ensureBaseline).toHaveBeenCalledTimes(2);
  expect(mocks.loadAgents).toHaveBeenCalledTimes(2);
});
it("surfaces backend and projection failures and permits an explicit retry", async () => {
  const service = new SubAgentBaselineService();
  mocks.ensureBaseline.mockRejectedValueOnce(new Error("Backend unavailable"));
  await expect(service.ensureBaselineMaterialized()).rejects.toThrow(
    "Backend unavailable"
  );
  expect(mocks.loadAgents).not.toHaveBeenCalled();
  mocks.loadAgents.mockRejectedValueOnce(new Error("Projection unavailable"));
  await expect(service.ensureBaselineMaterialized()).rejects.toThrow(
    "Projection unavailable"
  );
  mocks.loadAgents.mockResolvedValueOnce(false);
  await expect(service.ensureBaselineMaterialized()).rejects.toThrow(
    "列表刷新未完成"
  );
  await expect(service.ensureBaselineMaterialized()).resolves.toBeUndefined();
});
