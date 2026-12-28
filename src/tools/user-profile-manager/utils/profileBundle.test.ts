// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import {
  BundleError,
  parseBundle,
  bundleFormat,
  encodeImage,
} from "./profileBundle";
const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const run = (extra = {}) =>
  parseBundle(
    new TextEncoder().encode(
      JSON.stringify({
        format: bundleFormat,
        name: "M",
        content: "test",
        groups: [{ id: "g", name: "g" }],
        images: [{ name: "wave", group: "g", data }],
        packs: [{ group: "g", name: "g", cover: 0 }],
        portrait: 0,
        ...extra,
      })
    )
  );
it("keeps portable image data and SVG icons but drops local bindings", async () => {
  const icon = "/model-icons/skyreels.svg";
  const r = await run({
    icon,
    id: "old",
    quickActionSetIds: ["old"],
    enabled: true,
  });
  expect(r.profile).toEqual({ name: "M", content: "test", displayName: "" });
  expect(r.icon).toBe(icon);
  expect(encodeImage(r.images[0].bytes)).toBe(data);
  expect(r.packs[0].cover).toBe(0);
  expect(r.portrait).toBe(0);
});
it.each([
  ["missing portrait entry", { portrait: 2 }],
  [
    "reserved group",
    {
      groups: [
        { id: "g", name: "g" },
        { id: "All", name: "reserved" },
      ],
    },
  ],
  [
    "duplicate handle in a group",
    { images: Array(2).fill({ name: "wave", group: "g", data }) },
  ],
  ["parent segment in icon", { icon: "/model-icons/../private.png" }],
  ["icon query", { icon: "/model-icons/vcpchat.png?url" }],
  ["local icon URL", { icon: "file:///local" }],
  [
    "parent segment in image name",
    { images: [{ name: "../foo", group: "g", data }] },
  ],
  [
    "cover from another group",
    { packs: [{ group: "default", name: "bad", cover: 0 }] },
  ],
  ["invalid avatar bytes", { avatar: { data: btoa("not an image") } }],
])("rejects %s", async (_, value) => {
  await expect(run(value)).rejects.toThrow(BundleError);
});
