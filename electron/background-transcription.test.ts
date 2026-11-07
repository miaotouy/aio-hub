// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import JSZip from "jszip";
import os from "node:os";
import path from "node:path";
import { AssetManager } from "./asset-manager";
import { createBackgroundHostServices } from "./background-host-services";
import { ChatTranscriptionRuntime } from "../src/backend/chat/transcription-runtime";
import type { Asset } from "../src/types/asset-management";
import type { LlmRequestOptions } from "../src/llm-apis/common";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
let root: string,
  assets: AssetManager,
  runtime: ChatTranscriptionRuntime | undefined,
  assetRoot: string;
const emit = vi.fn();
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
beforeEach(async () => {
  root = await fs.mkdtemp(
    path.join(os.tmpdir(), "aiohub-transcription-owner-")
  );
  assets = new AssetManager({
    root,
    emit,
    trashItem: vi.fn(),
    inspectMedia: async () => ({ metadata: {} }),
  });
  assetRoot = (await assets.run("get_asset_base_path")) as string;
  emit.mockClear();
  await fs.mkdir(path.join(root, "transcription"));
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({
      modelIdentifier: "profile:saved",
      customPrompt: "Read {filename}",
      audio: {
        customPrompt: "",
        modelIdentifier: "profile:saved",
        temperature: 0.3,
      },
      enableRepetitionDetection: false,
    })
  );
});
afterEach(async () => {
  await runtime?.shutdown();
  runtime = undefined;
  const target = path.resolve(root),
    relative = path.relative(path.resolve(os.tmpdir()), target);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(target, { recursive: true, force: true });
});
async function importAudio() {
  return (await assets.run("import_asset_from_bytes", {
    bytes: new Uint8Array([1, 2, 3]),
    originalName: "sample.wav",
    options: { generateThumbnail: false },
  })) as Asset;
}
function owner(
  send: (request: LlmRequestOptions) => Promise<{ content: string }>,
  options: {
    dispose?: () => Promise<void>;
    beforePublish?: () => Promise<void>;
  } = {}
) {
  const sendRequest = vi.fn(send),
    dispose = vi.fn(options.dispose ?? (async () => {}));
  const handler = createBackgroundHostServices({
    environment: { root, runtimeRoot: root },
    configuration: { load: vi.fn() },
    keys: { run: vi.fn() },
    assets: {
      getRoot: async () => assetRoot,
      getById: async (id) =>
        (await assets.run("get_asset_by_id", { assetId: id })) as Asset | null,
      publishTranscription: async ({ assetId, ...data }) => {
        await options.beforePublish?.();
        return (await assets.run("update_asset_derived_data", {
          assetId,
          key: "transcription",
          data,
        })) as Asset;
      },
    },
  });
  const models = {
    createScope: async () => ({
      sendRequest,
      dispose,
      getProfiles: () => [
        {
          id: "profile",
          models: [
            { id: "saved", capabilities: { asr: true } },
            { id: "override", capabilities: { asr: true } },
          ],
        },
      ],
    }),
  } as unknown as Pick<ChannelModelServices, "createScope">;
  runtime = new ChatTranscriptionRuntime(
    root,
    {
      runtimeRoot: root,
      getAssetRoot: async () => assetRoot,
      getAssetById: async (id) =>
        (await assets.run("get_asset_by_id", { assetId: id })) as Asset | null,
      getLocalSecurity: async () => ({
        allowedDirectories: [],
        blackListRules: [],
        sandboxMode: "whitelist",
      }),
      publishTranscriptionResult: (reference) =>
        handler({
          type: "host-request",
          id: 1,
          method: "context.assets.publishTranscription",
          params: reference,
        }) as Promise<Asset>,
    },
    () => models
  );
  return { runtime, sendRequest, dispose, handler };
}
it("executes the production audio engine with saved configuration and persists a reopenable result through the real catalog", async () => {
  const asset = await importAudio();
  const state = owner(async () => ({
    content: "<think>private</think>保存的转写",
  }));
  const result = await state.runtime.execute({
    assetId: asset.id,
    overrideConfig: {
      audio: {
        modelIdentifier: "profile:override",
        customPrompt: "Recognize {filename}",
        temperature: 0.6,
        maxTokens: 2048,
      },
    },
  });
  expect(state.sendRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      profileId: "profile",
      modelId: "override",
      transcriptionInput: {
        prompt: "Recognize sample.wav",
        audio: {
          kind: "local-file",
          path: path.join(assetRoot, asset.path).replace(/\\/g, "/"),
          mediaType: "audio/wav",
          filename: "sample.wav",
        },
      },
    })
  );
  expect(result.task).toMatchObject({
    status: "completed",
    resultText: "保存的转写",
  });
  const info = result.asset.metadata?.derived?.transcription;
  expect(info).toMatchObject({
    provider: "profile:override",
    path: result.task.resultPath,
  });
  expect(await fs.readFile(path.join(assetRoot, info!.path!), "utf8")).toBe(
    "保存的转写"
  );
  expect(emit).toHaveBeenCalledWith(
    "asset-updated",
    expect.objectContaining({ id: asset.id })
  );
  expect(state.dispose).toHaveBeenCalledOnce();
  assets = new AssetManager({
    root,
    emit,
    trashItem: vi.fn(),
    inspectMedia: async () => ({ metadata: {} }),
  });
  expect(
    ((await assets.run("get_asset_by_id", { assetId: asset.id })) as Asset)
      .metadata?.derived?.transcription
  ).toEqual(info);
  const reference = {
    assetId: asset.id,
    path: info!.path!,
    provider: "profile:override",
    updatedAt: new Date().toISOString(),
  };
  for (const extra of [
    { path: "derived/audio/2026/other/transcription.md" },
    { path: "../escape" },
    { key: "other" },
    { provider: "x".repeat(1025) },
  ]) {
    await expect(
      state.handler({
        type: "host-request",
        id: 2,
        method: "context.assets.publishTranscription",
        params: { ...reference, ...extra },
      })
    ).rejects.toThrow();
  }
});
it("retains empty-content warnings in persisted result metadata", async () => {
  const asset = await importAudio(),
    state = owner(async () => ({ content: "" }));
  const result = await state.runtime.execute({ assetId: asset.id });
  expect(result.asset.metadata?.derived?.transcription).toMatchObject({
    warning: "模型返回空内容",
  });
  expect(
    await fs.readFile(path.join(assetRoot, result.task.resultPath!), "utf8")
  ).toBe("");
});
it("cancellation keeps the asset lease until model cleanup completes and publishes no unfinished result", async () => {
  const asset = await importAudio(),
    started = gate(),
    cleanup = gate();
  const state = owner(
    async (request) => {
      started.resolve();
      await new Promise<void>((_, reject) =>
        request.signal!.addEventListener(
          "abort",
          () => reject(request.signal!.reason),
          { once: true }
        )
      );
      return { content: "unreachable" };
    },
    { dispose: () => cleanup.promise }
  );
  const controller = new AbortController();
  const work = state.runtime.execute({
    assetId: asset.id,
    signal: controller.signal,
  });
  const rejected = expect(work).rejects.toThrow();
  await started.promise;
  controller.abort();
  await expect(state.runtime.execute({ assetId: asset.id })).rejects.toThrow(
    "正在转写"
  );
  let stopped = false;
  const shutdown = state.runtime.shutdown().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(stopped).toBe(false);
  cleanup.resolve();
  await Promise.all([rejected, shutdown]);
  expect(
    ((await assets.run("get_asset_by_id", { assetId: asset.id })) as Asset)
      .metadata?.derived?.transcription
  ).toBeUndefined();
});
it("drains an admitted catalog publication on cancellation and shutdown", async () => {
  const asset = await importAudio(),
    publishing = gate(),
    release = gate();
  const state = owner(async () => ({ content: "accepted result" }), {
    beforePublish: async () => {
      publishing.resolve();
      await release.promise;
    },
  });
  const controller = new AbortController();
  const work = state.runtime.execute({
    assetId: asset.id,
    signal: controller.signal,
  });
  await publishing.promise;
  controller.abort();
  let stopped = false;
  const shutdown = state.runtime.shutdown().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(stopped).toBe(false);
  release.resolve();
  const [result] = await Promise.all([work, shutdown]);
  expect(result.asset.metadata?.derived?.transcription?.path).toBe(
    result.task.resultPath
  );
  expect(result.task.resultText).toBe("accepted result");
});

it("extracts a DOCX in Bun and persists author text without requesting a model", async () => {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Author &lt;think&gt;literal&lt;/think&gt;</w:t></w:r></w:p></w:body></w:document>'
  );
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: await zip.generateAsync({ type: "uint8array" }),
    originalName: "author.docx",
    options: { generateThumbnail: false },
  })) as Asset;
  const state = owner(async () => {
    throw new Error("Unexpected model request");
  });
  const result = await state.runtime.execute({ assetId: asset.id });
  expect(result.result.text).toContain("<think>literal</think>");
  expect(
    await fs.readFile(path.join(assetRoot, result.task.resultPath!), "utf8")
  ).toContain("<think>literal</think>");
  expect(state.sendRequest).not.toHaveBeenCalled();
});
