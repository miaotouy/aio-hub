// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/platform/native/fs", () => ({}));
vi.mock("@/platform/native/path", () => ({}));
vi.mock("@/utils/appPath", () => ({}));
import { getAgentPrivateAssetPath } from "../agentPrivateAssetClient";

it("loads a 66-image grid within runtime capacity and continues after a missing asset", async () => {
  let active = 0;
  mocks.query.mockImplementation(async (_tool, _method, { path }) => {
    if (active >= 64) throw Error("RUNTIME_BUSY");
    active++;
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (path === "assets/4.png") throw Error("文件已移除");
      return "C:/assets/" + path;
    } finally {
      active--;
    }
  });
  const results = await Promise.allSettled(
    Array.from({ length: 66 }, (_, i) =>
      getAgentPrivateAssetPath("test-agent", `assets/${i}.png`)
    )
  );
  expect(results[4]).toMatchObject({
    status: "rejected",
    reason: { message: "文件已移除" },
  });
  for (const [i, result] of results.entries()) {
    if (i === 4) continue;
    expect(result).toEqual({
      status: "fulfilled",
      value: `C:/assets/assets/${i}.png`,
    });
  }
});
