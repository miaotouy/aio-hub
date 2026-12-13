// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { resolveFile } from "./file";

const signal = new AbortController().signal;
const graph = {
  "1": { class_type: "LoadImage", inputs: { image: "source.png" } },
  "2": { class_type: "PreviewImage", inputs: { images: ["1", 0] } },
  "3": { class_type: "SaveImage", inputs: { images: ["1", 0] } },
};
const workflow = {
  nodes: [{ id: 1, type: "LoadImage" }],
  extra: { linearData: { inputs: [["1", "image"]], outputs: ["3"] } },
};

it("uses the PNG execution graph and APP output selection without a browser", async () => {
  const file = JSON.stringify({ workflow, prompt: graph });
  await expect(resolveFile(file, 8188, undefined, signal)).resolves.toEqual({
    graph,
    targets: [{ id: "1", key: "image" }],
    outputs: ["3"],
  });
});
it("binds a canvas to the graph compiled by the selected ComfyUI instance", async () => {
  const result = await resolveFile(
    JSON.stringify(workflow),
    8190,
    async (port) => {
      expect(port).toBe(8190);
      return {
        html: JSON.stringify(graph),
        title: "ComfyUI",
        url: `http://127.0.0.1:${port}/`,
      };
    },
    signal
  );
  expect(result.targets).toEqual([{ id: "1", key: "image" }]);
  expect(result.outputs).toEqual(["3"]);
});
it("keeps saved values and finds standard image outputs in a plain API export", async () => {
  const file = JSON.stringify(graph);
  await expect(resolveFile(file, 8188, undefined, signal)).resolves.toEqual({
    graph,
    targets: [],
    outputs: ["2", "3"],
  });
});
it("rejects unrelated JSON and graphs without an image output", async () => {
  await expect(
    resolveFile('{"name":"photo"}', 8188, undefined, signal)
  ).rejects.toThrow(/执行图/);
  await expect(
    resolveFile(JSON.stringify({ 1: graph[1] }), 8188, undefined, signal)
  ).rejects.toThrow(/图片输出/);
});
