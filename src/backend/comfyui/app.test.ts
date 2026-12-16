// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  bindValues,
  describeInput,
  resolveApp,
  type HistoryEntry,
} from "./app";

function history(): HistoryEntry {
  const graph = {
    "76:6": { class_type: "CLIPTextEncode", inputs: { text: "sky" } },
    "76:3": {
      class_type: "KSampler",
      inputs: { steps: 20, positive: ["76:6", 0] },
    },
    "60": { class_type: "SaveImage", inputs: { filename_prefix: "photo" } },
  };
  const linearData = {
    inputs: [
      ["6", "text", { height: 100 }],
      ["3", "steps"],
    ],
    outputs: ["60"],
  };
  return {
    prompt: [
      1,
      "job",
      graph,
      {
        extra_pnginfo: { workflow: { id: "workflow", extra: { linearData } } },
      },
    ],
    status: { status_str: "success" },
    outputs: {
      "60": { images: [{ filename: "a.png", subfolder: "", type: "output" }] },
    },
  };
}

describe("ComfyUI APP Mode", () => {
  it("replays only public values on the compiled subgraph and preserves the saved defaults", () => {
    const resolved = resolveApp(history());
    const app = {
      ...resolved,
      defaultConnectionId: "local-8188",
      appId: "example",
      name: "photo",
      inputs: [
        describeInput(resolved.graph["76:6"], "text", [
          "STRING",
          { multiline: true },
        ]),
        describeInput(resolved.graph["76:3"], "steps", [
          "INT",
          { min: 1, max: 50 },
        ]),
      ],
    };
    const graph = bindValues(app, ["sea", 30]);
    expect(graph["76:6"].inputs.text).toBe("sea");
    expect(graph["76:3"].inputs).toEqual({ steps: 30, positive: ["76:6", 0] });
    expect(app.graph["76:3"].inputs.steps).toBe(20);
    expect(() => bindValues(app, ["sea", 51])).toThrow();
  });
  it("rejects ambiguous instances and connected inputs instead of overwriting links", () => {
    const entry = history();
    entry.prompt[2]["80:6"] = entry.prompt[2]["76:6"];
    expect(() => resolveApp(entry)).toThrow(/唯一/);
    entry.prompt[3].extra_pnginfo!.workflow!.extra!.linearData!.inputs = [
      ["3", "positive"],
    ];
    expect(() => resolveApp(entry)).toThrow(/计算/);
  });
  it("resolves a workflow-qualified widget only against its own graph", () => {
    const entry = history();
    const data = entry.prompt[3].extra_pnginfo!.workflow!.extra!.linearData!;
    data.inputs = [["workflow:76:3:steps", "steps"]];
    expect(resolveApp(entry).targets).toEqual([{ id: "76:3", key: "steps" }]);
    data.inputs = [["other:76:3:steps", "steps"]];
    expect(() => resolveApp(entry)).toThrow();
  });
});
