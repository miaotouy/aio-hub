// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { buildImportResources } from "../importResources";

it("keeps package order within sorted groups and attaches covers to their originals", () => {
  const files = {
    "avatar.png": new ArrayBuffer(1),
    "assets/avatar.png": new ArrayBuffer(2),
    "assets/song.mp3": new ArrayBuffer(3),
    "assets/.thumbnails/song.jpg": new ArrayBuffer(4),
    "assets/folder.png": new ArrayBuffer(5),
  };
  const { sections, rows } = buildImportResources(
    {
      icon: "avatar.png",
      assetGroups: [
        { id: "later", displayName: "Later", sortOrder: 2 },
        { id: "first", displayName: "First", sortOrder: 1, icon: "folder.png" },
      ],
      assets: [
        {
          id: "track",
          type: "audio",
          group: "first",
          path: "song.mp3",
          filename: "music.mp3",
          thumbnailPath: "assets\\.thumbnails\\song.jpg",
        },
        {
          id: "art",
          type: "image",
          group: "first",
          path: "assets/avatar.png",
          filename: "art.png",
        },
      ],
    },
    files
  );
  expect(sections.map((s) => [s.name, s.rows.length]).slice(0, 2)).toEqual([
    ["First", 2],
    ["Later", 0],
  ]);
  expect(rows.map((r) => r.path)).toEqual([
    "assets/song.mp3",
    "assets/avatar.png",
    "avatar.png",
  ]);
  expect(rows[0].thumbnail).toBe("assets/.thumbnails/song.jpg");
  expect(sections[0].icon).toBe("assets/folder.png");
});

it("keeps references visible without package bytes and groups orphaned and unassigned assets together", () => {
  const { sections } = buildImportResources(
    {
      assets: [
        {
          id: "scene",
          type: "image",
          group: "old",
          path: "assets/scene.png",
          filename: "scene.png",
        },
        {
          id: "note",
          type: "file",
          path: "assets/note.txt",
          filename: "note.txt",
        },
      ],
    },
    {}
  );
  expect(sections.map((s) => s.rows.map((r) => r.name))).toEqual([
    ["scene", "note"],
  ]);
});
