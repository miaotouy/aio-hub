// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createMediaAgentTool, type MediaAgentPorts } from "./tool";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ToolCallContext } from "../tools/types";
import type { ToolArguments } from "../../shared/runtime/tools";

async function fixture(image: ToolArguments[string]) {
  const profiles = ["first", "second", "disabled"].map((id) => ({
    id,
    name: id,
    type: "openai",
    enabled: id !== "disabled",
    models: [
      {
        id: "image:model",
        name: id,
        capabilities: { imageGeneration: true },
        mediaGenParams: {
          background: {
            supported: true,
            options: [
              { value: "opaque", label: "不透明" },
              { value: "transparent", label: "透明" },
            ],
          },
          quality: {
            supported: true,
            default: id === "first" ? "low" : "high",
            options: [
              { value: "low", label: "low" },
              { value: "high", label: "high" },
            ],
          },
          ...(id === "second"
            ? { batchSize: { supported: true, default: 2, max: 4 } }
            : {}),
        },
      },
    ],
  })) as LlmProfile[];
  const generate = vi.fn(async () => ({ assets: [], assetIds: [] }));
  const tool = createMediaAgentTool({
    settings: async () => ({ image }),
    profiles: async () => profiles,
    generate,
    queryTask: vi.fn(),
    readReferenceImage: vi.fn<MediaAgentPorts["readReferenceImage"]>(
      async (id) => ({
        type: "image",
        id,
        b64: `data:image/png;base64,${id}`,
      })
    ),
    resolveAssetPath: vi.fn(),
  } satisfies MediaAgentPorts);
  const context = {
    signal: new AbortController().signal,
    taskId: "task",
    settings: {},
  } as ToolCallContext;
  const methods = await tool.getMethods!(context.signal);
  const invoke = async (name: string, args: ToolArguments = {}) =>
    methods.find((m) => m.metadata.name === name)!.invoke(args, context);
  return { invoke, generate, methods, context };
}

describe("Agent media model selection", () => {
  it("passes transparent output and a current-chat edit mask to the media request", async () => {
    const { invoke, generate, context } = await fixture("first:image:model");
    Object.assign(context, {
      chatSessionId: "chat",
      referenceMediaAssetIds: ["original", "mask"],
    });
    expect(
      await invoke("get_model_parameters", { kind: "image" })
    ).toMatchObject({
      parameters: expect.arrayContaining([
        expect.objectContaining({
          name: "background",
          choices: ["opaque", "transparent"],
        }),
      ]),
    });
    await invoke("generate_image", {
      prompt: "edit wings",
      background: "transparent",
      reference_asset_ids: ["original"],
      mask_asset_id: "mask",
    });
    expect(generate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        background: "transparent",
        inputAttachments: [expect.objectContaining({ id: "original" })],
        mask: "data:image/png;base64,mask",
      }),
      "image",
      expect.anything()
    );
    await expect(
      invoke("generate_image", { prompt: "edit", mask_asset_id: "mask" })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(
      invoke("generate_image", {
        prompt: "edit",
        reference_asset_ids: ["original"],
        mask_asset_id: "unshared",
      })
    ).rejects.toMatchObject({ code: "REFERENCE_NOT_IN_CONTEXT" });
    expect(generate).toHaveBeenCalledOnce();
  });
  it("lists all usable bindings and uses the selected model's parameters and defaults", async () => {
    const { invoke, generate, methods } = await fixture([
      "first:image:model",
      "second:image:model",
      "disabled:image:model",
      "second:image:model",
    ]);
    expect(await invoke("list_models")).toMatchObject({
      models: [
        { model: "first:image:model", isDefault: true },
        { model: "second:image:model", isDefault: false },
      ],
    });
    expect(
      await invoke("get_model_parameters", {
        kind: "image",
        model: "second:image:model",
      })
    ).toMatchObject({
      profileId: "second",
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: "n", defaultValue: 2 }),
        expect.objectContaining({ name: "quality", defaultValue: "high" }),
      ]),
    });
    expect(
      methods
        .find((m) => m.metadata.name === "generate_image")!
        .metadata.parameters.find((p) => p.name === "quality")?.defaultValue
    ).toBeUndefined();
    await invoke("generate_image", {
      prompt: "draw",
      model: "second:image:model",
    });
    expect(generate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        profileId: "second",
        modelId: "image:model",
        quality: "high",
        n: 2,
      }),
      "image",
      expect.anything()
    );
    await invoke("generate_image", { prompt: "draw" });
    expect(generate).toHaveBeenLastCalledWith(
      expect.objectContaining({ profileId: "first", quality: "low" }),
      "image",
      expect.anything()
    );
  });
  it("keeps single-model bindings and rejects models outside the usable bindings", async () => {
    const { invoke, generate } = await fixture("first:image:model");
    expect(
      await invoke("get_model_parameters", { kind: "image" })
    ).toMatchObject({ profileId: "first" });
    await invoke("generate_image", { prompt: "draw" });
    expect(generate).toHaveBeenCalledOnce();
    await expect(
      invoke("generate_image", { prompt: "draw", model: "second:image:model" })
    ).rejects.toMatchObject({ code: "MEDIA_MODEL_UNAVAILABLE" });
    await expect(
      invoke("get_model_parameters", {
        kind: "image",
        model: "second:image:model",
      })
    ).rejects.toMatchObject({ code: "MEDIA_MODEL_UNAVAILABLE" });
    expect(generate).toHaveBeenCalledOnce();
  });
});
