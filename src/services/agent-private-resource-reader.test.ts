// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./backend-tools-client", () => ({ backendToolsClient: { query } }));
import { readAgentPrivateResource } from "./agent-private-resource-reader";
beforeEach(() => {
  query.mockReset();
});
it("reads private image bytes across bounded chunks with stable version and original ownership", async () => {
  query
    .mockResolvedValueOnce({
      data: btoa("abc"),
      offset: 3,
      size: 5,
      version: "v1",
    })
    .mockResolvedValueOnce({
      data: btoa("de"),
      offset: 5,
      size: 5,
      version: "v1",
    });
  expect(
    await readAgentPrivateResource(
      "target",
      "assets/import-batch/assets/avatar.png"
    )
  ).toEqual(new Uint8Array([97, 98, 99, 100, 101]));
  expect(query.mock.calls.map((c) => c[2])).toEqual(
    [0, 3].map((offset) => ({
      agentId: "target",
      path: "assets/import-batch/assets/avatar.png",
      offset,
      length: 2 * 1024 * 1024,
    }))
  );
});
it.each([
  { data: btoa("d"), offset: 4, size: 5, version: "v2" },
  { data: "", offset: 3, size: 5, version: "v1" },
])(
  "rejects replacement or stalled reads instead of caching partial bytes",
  async (second) => {
    query
      .mockResolvedValueOnce({
        data: btoa("abc"),
        offset: 3,
        size: 5,
        version: "v1",
      })
      .mockResolvedValueOnce(second);
    await expect(
      readAgentPrivateResource("target", "avatar.png")
    ).rejects.toThrow();
  }
);
