// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { openAiImageAdapter } from "@aiohub/llm-core";
import { toCoreImageRequest } from "../../llm-apis/adapters/media-input";
import { filterParametersByCapabilities } from "../../llm-apis/request-builder";
import type { MediaGenerationOptions } from "../../llm-apis/types";
import { createMediaAgentTool, type MediaAgentPorts } from "./tool";
import type { LlmProfile } from "../../types/llm-profiles";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import { MEDIA_AGENT_TOOL_ID } from "../../shared/runtime/media-generation";
import { chatMediaReceipt } from "./task-status";

async function fixture(
  image: ToolArguments[string],
  extra: LlmProfile[] = [],
  settings: ToolArguments = {}
) {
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
  const generate = vi.fn<MediaAgentPorts["generate"]>(async () => ({
    assets: [],
    assetIds: [],
  }));
  const agentImages = vi.fn<NonNullable<MediaAgentPorts["agentImages"]>>();
  const readReferenceImage = vi.fn<MediaAgentPorts["readReferenceImage"]>(
    async (id) => ({
      type: "image",
      id,
      b64: `data:image/png;base64,${id}`,
    })
  );
  const tool = createMediaAgentTool({
    settings: async () => ({ image, ...settings }),
    profiles: async () => [...profiles, ...extra],
    generate,
    queryTask: vi.fn(),
    cancelTask: vi.fn(),
    agentImages,
    readReferenceImage,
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
  return {
    invoke,
    generate,
    methods,
    context,
    agentImages,
    readReferenceImage,
    profiles,
  };
}

describe("Agent Images protocol fields", () => {
  it("preserves explicit JSON types and count through compatible-channel filtering and wire encoding", async () => {
    const { invoke, generate, profiles } = await fixture("second:image:model");
    const params = {
      n: 3,
      size: "2560x1440",
      quality: "future",
      complexity: "high",
      output_format: "webp",
      custom: { enabled: false, values: [0, null] },
    };
    expect(
      await invoke("get_model_parameters", { kind: "image" })
    ).toMatchObject({
      parameters: [
        { path: "inputs.reference_images" },
        { path: "inputs.mask_asset_id" },
        { path: "params.quality", choices: ["low", "high"] },
        { path: "params.background", choices: ["opaque", "transparent"] },
        { path: "params.n", min: 1, max: 4, defaultValue: 2 },
      ],
    });
    await invoke("generate", { kind: "image", prompt: "draw", params });
    const options = generate.mock.calls[0][0];
    const filtered = filterParametersByCapabilities(
      options,
      { ...profiles[1], type: "openai-compatible" },
      profiles[1].models[0]
    );
    const request = await toCoreImageRequest(
      filtered as MediaGenerationOptions
    );
    const wire = openAiImageAdapter.buildRequest(
      { provider: "openai", baseUrl: "https://example.test/v1" },
      request
    );
    expect(wire.body).toEqual({
      kind: "json",
      value: { model: "image:model", prompt: "draw", ...params },
    });
  });

  it("rejects conflicts, invalid batch sizes and native file references before generation", async () => {
    const { invoke, generate } = await fixture("second:image:model");
    for (const [key, value] of Object.entries({
      prompt: "override",
      async: true,
      image: "other",
      n: 5,
      custom: [{ kind: "managed-asset-ref", assetId: "unbound" }],
    })) {
      await expect(
        invoke("generate", {
          kind: "image",
          prompt: "draw",
          params: { [key]: value },
        })
      ).rejects.toMatchObject({
        code: "INVALID_ARGUMENTS",
        message: expect.stringContaining(`params.${key}`),
      });
    }
    expect(generate).not.toHaveBeenCalled();
  });
});

describe("Agent media model selection", () => {
  it("dispatches each kind with its own options and rejects misplaced inputs before generation", async () => {
    const profile = {
      id: "media",
      name: "Media",
      enabled: true,
      type: "minimax-music",
      models: [
        {
          id: "clip",
          capabilities: { videoGeneration: true },
          mediaGenParams: {
            duration: { supported: true, default: 4 },
            generateAudio: { supported: true, default: true },
          },
        },
        { id: "voice", capabilities: { audioGeneration: true } },
        { id: "song", capabilities: { musicGeneration: true } },
      ],
    } as LlmProfile;
    const { invoke, generate } = await fixture("first:image:model", [profile], {
      video: "media:clip",
      speech: "media:voice",
      music: "media:song",
    });
    await invoke("generate", {
      kind: "video",
      prompt: "turn",
      params: { generate_audio: false },
    });
    await invoke("generate", {
      kind: "speech",
      prompt: "hello",
      params: { voice: "v", audio_format: "wav", speed: 1.2 },
    });
    await invoke("generate", {
      kind: "music",
      prompt: "sunrise",
      params: { lyrics: "hello", is_instrumental: false },
    });
    expect(generate.mock.calls.map(([options]) => options)).toMatchObject([
      {
        modelId: "clip",
        mediaOperation: "video",
        durationSeconds: 4,
        generateAudio: false,
      },
      {
        modelId: "voice",
        mediaOperation: "audio",
        audioConfig: { voice: "v", responseFormat: "wav", speed: 1.2 },
      },
      {
        modelId: "song",
        mediaOperation: "music",
        params: { lyrics: "hello", is_instrumental: false },
      },
    ]);
    await expect(
      invoke("generate", {
        kind: "speech",
        prompt: "hello",
        params: { duration: 2 },
      })
    ).rejects.toThrow(/params.duration/);
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "edit",
        reference_images: ["ref"],
      })
    ).rejects.toThrow(/inputs.reference_images/);
    expect(generate).toHaveBeenCalledTimes(3);
  });
  it("honors a channel's prompt-only override over older transparent parameter choices", async () => {
    const { invoke } = await fixture("relay:image", [
      {
        id: "relay",
        name: "Relay",
        type: "openai",
        enabled: true,
        models: [
          {
            id: "image",
            capabilities: { imageGeneration: true },
            mediaGenParams: {
              transparency: "prompt",
              background: {
                supported: true,
                options: [
                  { label: "自动", value: "auto" },
                  { label: "透明", value: "transparent" },
                ],
              },
            },
          },
        ],
      },
    ] as LlmProfile[]);
    expect(
      await invoke("get_model_parameters", { kind: "image" })
    ).toMatchObject({
      transparency: "prompt",
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: "background", choices: ["auto"] }),
      ]),
    });
  });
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
    await invoke("generate", {
      kind: "image",
      prompt: "edit wings",
      params: { background: "transparent" },
      inputs: { reference_asset_ids: ["original"], mask_asset_id: "mask" },
    });
    expect(generate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        background: "transparent",
        inputAttachments: [expect.objectContaining({ id: "original" })],
        mask: "data:image/png;base64,mask",
      }),
      "image",
      expect.anything(),
      expect.any(Function)
    );
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "edit",
        inputs: { mask_asset_id: "mask" },
      })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "edit",
        inputs: {
          reference_asset_ids: ["original"],
          mask_asset_id: "unshared",
        },
      })
    ).rejects.toMatchObject({ code: "REFERENCE_NOT_IN_CONTEXT" });
    expect(generate).toHaveBeenCalledOnce();
  });
  it("lists all usable bindings and uses the selected model's parameters and defaults", async () => {
    const { invoke, generate } = await fixture([
      "first:image:model",
      "second:image:model",
      "disabled:image:model",
      "second:image:model",
    ]);
    expect(await invoke("list_models")).toMatchObject({
      models: [
        {
          model: "first:image:model",
          isDefault: true,
          transparency: "parameter",
        },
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
    await invoke("generate", {
      kind: "image",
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
    await invoke("generate", { kind: "image", prompt: "draw" });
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
    await invoke("generate", { kind: "image", prompt: "draw" });
    expect(generate).toHaveBeenCalledOnce();
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "draw",
        model: "second:image:model",
      })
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

const ref = "agent-asset://source01/setting/标准立绘";
const privateImage = {
  type: "image" as const,
  id: "agent-asset-entry://self/portrait",
  name: "标准立绘",
  mimeType: "image/png",
  size: 3,
  b64: "data:image/png;base64,QUJD",
};

async function imageFixture() {
  const setup = await fixture(["first:image:model", "second:image:model"]);
  Object.assign(setup.context, {
    chatSessionId: "chat",
    referenceMediaAssetIds: ["pose", "mask"],
  });
  setup.agentImages.mockResolvedValue(privateImage);
  return setup;
}

describe("Agent image references", () => {
  it("keeps preflight progress attached to the turn and only acknowledges admitted generation", async () => {
    const { invoke, context, agentImages, generate, methods } =
      await imageFixture();
    const args = {
      kind: "image",
      prompt: "edit",
      async: true,
      inputs: { reference_images: [ref] },
    };
    await expect(invoke("generate", args)).rejects.toMatchObject({
      code: "ASYNC_MEDIA_UNAVAILABLE",
    });
    const method = methods.find((item) => item.metadata.name === "generate")!;
    const task: ToolTaskSnapshot = {
      id: context.taskId,
      operationId: "op",
      toolId: MEDIA_AGENT_TOOL_ID,
      method: "generate",
      caller: "agent",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
      owner: {
        kind: "chatGeneration",
        generationId: "turn",
        sessionId: "chat",
      },
      agent: { id: "agent", revision: 1 },
      requestSummary: await method.summarizeRequest!(args),
    };
    Object.assign(context, { allowAsyncMedia: true });
    context.reportProgress = (message, value, data) => {
      task.progress = { message, value, data };
    };
    agentImages.mockImplementation(async (_, call) => {
      call.reportProgress("正在读取参考图", 0);
      expect(chatMediaReceipt(task).status).toBe("running");
      return privateImage;
    });
    generate.mockImplementation(async (_, _kind, call) => {
      call.reportProgress("排队中", 0);
      expect(chatMediaReceipt(task).result).toMatchObject({
        accepted: true,
        task_id: task.id,
      });
      expect(
        chatMediaReceipt({ ...task, status: "waitingApproval" }).status
      ).toBe("waitingApproval");
      return { assets: [], assetIds: [] };
    });
    await invoke("generate", args);
    expect(chatMediaReceipt({ ...task, status: "cancelled" }).status).toBe(
      "cancelled"
    );
  });

  it("reads each source once, preserves mixed positions and keeps the mask separate", async () => {
    const {
      invoke,
      generate,
      context,
      agentImages,
      readReferenceImage,
      profiles,
    } = await imageFixture();
    const result = await invoke("generate", {
      kind: "image",
      model: "second:image:model",
      prompt: "edit",
      inputs: {
        reference_images: [
          ref,
          { asset_id: "pose" },
          ref,
          { asset_id: "pose" },
        ],
        mask_asset_id: "pose",
      },
    });
    expect(agentImages).toHaveBeenCalledExactlyOnceWith(
      ref,
      context,
      expect.stringContaining("reference_images[0]")
    );
    expect(readReferenceImage).toHaveBeenCalledExactlyOnceWith(
      "pose",
      context.signal
    );
    const [options, , , check] = generate.mock.calls[0];
    const pose = expect.objectContaining({ id: "pose" });
    expect(options.inputAttachments).toEqual([
      privateImage,
      pose,
      privateImage,
      pose,
    ]);
    expect(options.mask).toBe("data:image/png;base64,pose");
    expect(options).not.toHaveProperty("reference_images");
    expect(result).toMatchObject({ assetIds: [], localMedia: [] });
    await check!(profiles[1], "image:model");
    await expect(
      check!({ ...profiles[1], type: "openrouter" }, "image:model")
    ).rejects.toThrow(/mask_asset_id/);
  });

  it("validates both input forms and the chat scope before reading any private image", async () => {
    const { invoke, generate, agentImages, readReferenceImage } =
      await imageFixture();
    const send = (args: ToolArguments) =>
      invoke("generate", { kind: "image", prompt: "edit", inputs: args });
    await expect(
      send({ reference_images: [ref], reference_asset_ids: [] })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(
      send({ reference_images: [ref, "pose"] })
    ).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
      message: expect.stringContaining("reference_images[1]"),
    });
    await expect(
      send({ reference_images: [ref, { asset_id: "foreign" }] })
    ).rejects.toMatchObject({
      code: "REFERENCE_NOT_IN_CONTEXT",
      message: expect.stringContaining("reference_images[1]"),
    });
    await expect(
      send({ reference_asset_ids: ["pose", privateImage.id] })
    ).rejects.toThrow(/reference_asset_ids\[1\]/);
    await expect(
      send({ reference_images: [ref], mask_asset_id: "foreign" })
    ).rejects.toMatchObject({
      code: "REFERENCE_NOT_IN_CONTEXT",
      message: expect.stringContaining("mask_asset_id"),
    });
    await expect(
      send({ reference_images: Array(17).fill(ref) })
    ).rejects.toThrow(/reference_images\[16\]/);
    expect(agentImages).not.toHaveBeenCalled();
    expect(readReferenceImage).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("preserves the failing position and denial reason without submitting a partial set", async () => {
    const { invoke, generate, agentImages, readReferenceImage } =
      await imageFixture();
    agentImages.mockRejectedValueOnce(
      new ToolRuntimeError("AGENT_IMAGE_ACCESS_DENIED", "未找到当前角色的图片")
    );
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "edit",
        inputs: { reference_images: [{ asset_id: "pose" }, ref] },
      })
    ).rejects.toMatchObject({
      code: "AGENT_IMAGE_ACCESS_DENIED",
      message: expect.stringMatching(
        /reference_images\[1\].*未找到当前角色的图片/
      ),
    });
    readReferenceImage.mockResolvedValueOnce(null);
    await expect(
      invoke("generate", {
        kind: "image",
        prompt: "edit",
        inputs: { reference_images: [ref, ref, { asset_id: "pose" }] },
      })
    ).rejects.toMatchObject({
      code: "REFERENCE_IMAGE_UNAVAILABLE",
      message: expect.stringContaining("reference_images[2]"),
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it("checks every physical route, counting repeated positions and respecting adapter changes", async () => {
    const { invoke, generate, profiles } = await imageFixture();
    await invoke("generate", {
      kind: "image",
      prompt: "compose",
      inputs: { reference_asset_ids: Array(4).fill("pose") },
    });
    const check = generate.mock.calls[0][3]!;
    const physical: LlmProfile = {
      ...profiles[0],
      type: "openai-compatible",
      channelType: "siliconflow",
    };
    await check(profiles[0], "image:model");
    await expect(check(physical, "image:model")).rejects.toThrow(
      /reference_asset_ids\[3\].*3 张/
    );
    await check({ ...physical, type: "gemini" }, "image:model");
    const single = "Qwen/Qwen-Image-Edit";
    await expect(
      check(
        { ...physical, models: [{ ...physical.models[0], id: single }] },
        single
      )
    ).rejects.toThrow(/reference_asset_ids\[1\].*首张/);
  });
});
