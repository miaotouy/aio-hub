// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { bindValues, type Graph, type Snapshot } from "./app";
import { connectionFromInput, localConnection } from "./connection";
import { preflight } from "./preflight";

const local = localConnection(8188, "source");
const other = localConnection(8192, "other");
const remote = connectionFromInput(
  { kind: "remote", name: "GPU", apiBaseUrl: "https://gpu.test/api" },
  "gpu"
);
function snapshot(graph: Graph): Snapshot {
  return {
    appId: "app",
    name: "photo",
    defaultConnectionId: local.connectionId,
    graph,
    inputs: [],
    targets: [],
    outputs: [],
  };
}
const loadImage = { class_type: "LoadImage", inputs: { image: "old.png" } };
const imageInfo = async () => ({
  LoadImage: { input: { required: { image: [["old.png"]] } } },
});

it("skips queries on the original local service, including legacy snapshots", async () => {
  const app = snapshot({ "1": loadImage });
  const query = vi.fn(async () => ({}));
  await preflight(app, app.graph, local, query);
  const moved = {
    ...app,
    editorConnectionId: local.connectionId,
    defaultConnectionId: other.connectionId,
  };
  await preflight(moved, app.graph, local, query);
  await preflight(
    { ...moved, sourceApiBaseUrl: local.apiBaseUrl },
    app.graph,
    local,
    query
  );
  expect(query).not.toHaveBeenCalled();
  await expect(preflight(moved, app.graph, other, imageInfo)).rejects.toThrow(
    /old\.png.*APP Builder.*重新绑定/
  );
});

it("detects an address change even when the connection ID and file listing match", async () => {
  const app = {
    ...snapshot({ "7": loadImage }),
    editorConnectionId: remote.connectionId,
    sourceApiBaseUrl: remote.apiBaseUrl,
  };
  const query = vi.fn(imageInfo);
  await preflight(app, app.graph, remote, query);
  expect(query).toHaveBeenCalledWith("LoadImage");
  const replacement = { ...remote, apiBaseUrl: "https://gpu.test/other" };
  await expect(preflight(app, app.graph, replacement, query)).rejects.toThrow(
    /LoadImage.*old\.png.*重新绑定/
  );
});

it("exempts only the exact image input scheduled for upload, even across instances of one type", async () => {
  const app = snapshot({ "1": loadImage, "2": structuredClone(loadImage) });
  app.inputs = [{ label: "参考图", kind: "image", initial: "" }];
  app.targets = [{ id: "1", key: "image" }];
  const graph = bindValues(app, ["asset-id"]);
  const query = vi.fn(imageInfo);
  await expect(preflight(app, graph, remote, query)).rejects.toThrow(
    /LoadImage.*2.*old\.png/
  );
  expect(query).toHaveBeenCalledTimes(1);
  expect(graph["1"].inputs.image).toBe("asset-id");
});

it("recognizes an optional custom upload widget before checking its file list", async () => {
  const app = snapshot({
    "8": { class_type: "Reference", inputs: { mask: "mask.png" } },
  });
  await expect(
    preflight(app, app.graph, remote, async () => ({
      Reference: {
        input: { optional: { mask: [[], { image_upload: true }] } },
      },
    }))
  ).rejects.toThrow(/Reference.*mask\.png.*重新绑定/);
});

it("reports a missing node even when it has no public controls", async () => {
  const app = snapshot({ "5": { class_type: "CustomLoader", inputs: {} } });
  await expect(
    preflight(app, app.graph, remote, async () => ({}))
  ).rejects.toThrow(/CustomLoader.*5/);
});

it("checks the bound model and the optional model saved outside the form", async () => {
  const app = snapshot({
    "3": { class_type: "Loader", inputs: { model: "old", vae: "private.vae" } },
  });
  app.inputs = [
    { label: "模型", kind: "choice", initial: "old", options: ["old", "new"] },
  ];
  app.targets = [{ id: "3", key: "model" }];
  const graph = bindValues(app, ["new"]);
  const info = async () => ({
    Loader: {
      input: {
        required: { model: [["new"]] },
        optional: { vae: ["COMBO", { options: ["available.vae"] }] },
      },
    },
  });
  await expect(preflight(app, graph, remote, info)).rejects.toThrow(
    /Loader.*private\.vae/
  );
  delete graph["3"].inputs.vae;
  await preflight(app, graph, remote, info);
  await expect(preflight(app, app.graph, remote, info)).rejects.toThrow(
    /Loader.*model.*old/
  );
});

it("distinguishes missing required inputs from links and falsy values", async () => {
  const app = snapshot({
    "3": {
      class_type: "Sampler",
      inputs: { seed: 0, enabled: false, text: "", clip: ["1", 0] },
    },
  });
  const required = {
    seed: ["INT"],
    enabled: ["BOOLEAN"],
    text: ["STRING"],
    clip: [["clip"]],
  };
  const info = async () => ({ Sampler: { input: { required } } });
  await preflight(app, app.graph, remote, info);
  delete app.graph["3"].inputs.clip;
  await expect(preflight(app, app.graph, remote, info)).rejects.toThrow(
    /Sampler.*必填.*clip/
  );
});
