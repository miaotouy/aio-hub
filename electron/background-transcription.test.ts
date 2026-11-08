// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import JSZip from "jszip";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createCanvas } from "@napi-rs/canvas";
import { once } from "node:events";
import {
  installRasterRuntimeFixture,
  longImageFixture,
  pngFixture,
} from "./fixtures/raster-image";
import { installPdfRuntimeFixture } from "./fixtures/pdf-runtime";
import { pdfFixture } from "./fixtures/pdf";
import type { LlmModelInfo } from "../src/types/llm-profiles";
let app: string;
beforeAll(async () => {
  app = await installRasterRuntimeFixture();
  await installPdfRuntimeFixture(app);
});
import os from "node:os";
import path from "node:path";
import { AssetManager } from "./asset-manager";
import { createBackgroundHostServices } from "./background-host-services";
import { ChatTranscriptionTasks } from "../src/backend/chat/transcription-tasks";
import { transcriptionResultPath } from "../src/background-runtime/host/transcription-result";
import { ChatTranscriptionRuntime } from "../src/backend/chat/transcription-runtime";
import type { PluginOcrRunner } from "../src/shared/runtime/plugin-ocr-client";
import type { OcrExtension } from "../src/tools/smart-ocr/platform/types";
import type { Asset } from "../src/types/asset-management";
import type { LlmRequestOptions } from "../src/llm-apis/common";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
let root: string,
  assets: AssetManager,
  runtime: ChatTranscriptionRuntime | undefined,
  taskOwner: ChatTranscriptionTasks | undefined,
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
  await taskOwner?.shutdown();
  taskOwner = undefined;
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
    raster?: boolean;
    capabilities?: LlmModelInfo["capabilities"];
    pluginOcr?: PluginOcrRunner;
    extensions?: OcrExtension[];
  } = {}
) {
  const sendRequest = vi.fn(send),
    dispose = vi.fn(options.dispose ?? (async () => {}));
  const handler = createBackgroundHostServices({
    environment: { root, runtimeRoot: options.raster ? app : root },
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
            {
              id: "saved",
              capabilities: { asr: true, ...options.capabilities },
            },
            {
              id: "override",
              capabilities: { asr: true, ...options.capabilities },
            },
          ],
        },
      ],
    }),
  } as unknown as Pick<ChannelModelServices, "createScope">;
  runtime = new ChatTranscriptionRuntime(
    root,
    {
      runtimeRoot: options.raster ? app : root,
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
    () => models,
    undefined,
    undefined,
    undefined,
    options.pluginOcr,
    async () => options.extensions ?? []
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

it("slices real images, respects the saved model size limit and publishes the complete VLM transcript", async () => {
  const image = longImageFixture();
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: new Uint8Array(image.buffer),
    originalName: "long.png",
    options: { generateThumbnail: false },
  })) as Asset;
  const state = owner(
    async (request) => {
      const content = request.messages[0].content;
      if (!Array.isArray(content)) throw Error("Expected multimodal content");
      const images = content.filter((item) => item.type === "image");
      expect(images.length).toBeGreaterThan(1);
      for (const item of images) {
        const png = Buffer.from(item.imageBase64!, "base64");
        expect(png.readUInt32BE(16)).toBeLessThanOrEqual(64);
        expect(png.readUInt32BE(20)).toBeLessThanOrEqual(64);
      }
      return { content: "long image transcript" };
    },
    { raster: true, capabilities: { vision: true, maxImageDimension: 64 } }
  );
  const result = await state.runtime.execute({
    assetId: asset.id,
    overrideConfig: {
      imageSlicerConfig: {
        aspectRatioThreshold: 3,
        blankThreshold: 0.3,
        minBlankHeight: 20,
        minCutHeight: 150,
        cutLineOffset: 0.2,
      },
    },
  });
  expect(
    await fs.readFile(path.join(assetRoot, result.task.resultPath!), "utf8")
  ).toBe("long image transcript");
});
it("renders real PDF pages in a child and preserves the production five-page model batches", async () => {
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: new Uint8Array(pdfFixture(6)),
    originalName: "six-pages.pdf",
    options: { generateThumbnail: false },
  })) as Asset;
  let page = 0;
  const state = owner(
    async (request) => {
      const content = request.messages[0].content;
      if (!Array.isArray(content)) throw Error("Expected multimodal content");
      const images = content.filter((item) => item.type === "image");
      expect(images).toHaveLength(page++ === 0 ? 5 : 1);
      return { content: `batch ${page}` };
    },
    { raster: true, capabilities: { vision: true } }
  );
  const result = await state.runtime.execute({ assetId: asset.id });
  expect(state.sendRequest).toHaveBeenCalledTimes(2);
  const text = await fs.readFile(
    path.join(assetRoot, result.task.resultPath!),
    "utf8"
  );
  expect(text).toContain("batch 1");
  expect(text).toContain("batch 2");
}, 15000);
it("uses saved custom cloud OCR through backend networking and persists text through the asset catalog", async () => {
  const image = pngFixture(30, 20, () => [255, 255, 255, 255]);
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: new Uint8Array(image.buffer),
    originalName: "cloud.png",
    options: { generateThumbnail: false },
  })) as Asset;
  const received: unknown[] = [];
  const server = createServer(async (request, response) => {
    const buffers = [];
    for await (const part of request) buffers.push(part);
    received.push({
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(buffers).toString()),
    });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ text: "cloud OCR persisted" }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing loopback address");
  await fs.mkdir(path.join(root, "smart-ocr"));
  await fs.mkdir(path.join(root, "ocr-service"));
  await fs.writeFile(
    path.join(root, "smart-ocr/config.json"),
    JSON.stringify({
      currentEngineType: "cloud",
      engineConfigs: { cloud: { activeProfileId: "custom" } },
    })
  );
  await fs.writeFile(
    path.join(root, "ocr-service/profiles.json"),
    JSON.stringify({
      profiles: [
        {
          id: "custom",
          enabled: true,
          provider: "custom",
          apiRequest: {
            urlTemplate: `http://127.0.0.1:${address.port}/ocr`,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer {{key}}",
            },
            bodyTemplate: '{"image":"{{imageBase64}}"}',
            variables: [{ key: "key", value: "$&$1" }],
            resultPath: "data[0].text",
          },
        },
      ],
    })
  );
  try {
    const state = owner(
      async () => {
        throw Error("Unexpected model request");
      },
      { raster: true }
    );
    const result = await state.runtime.execute({
      assetId: asset.id,
      overrideConfig: { image: { mode: "ocr" }, enableImageSlicer: false },
    });
    expect(result.asset.metadata?.derived?.transcription?.path).toBe(
      result.task.resultPath
    );
    expect(
      await fs.readFile(path.join(assetRoot, result.task.resultPath!), "utf8")
    ).toBe("cloud OCR persisted");
    expect(result.asset.metadata?.derived?.transcription?.provider).toBe(
      "ocr:cloud:custom"
    );
    expect(received).toEqual([
      { authorization: "Bearer $&$1", body: { image: expect.any(String) } },
    ]);
    expect(state.sendRequest).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});

it.skipIf(process.platform !== "win32")(
  "recognizes repeatedly in a real Bun child after native readiness checks without invalidating WinRT factories",
  async (context) => {
    const canvas = createCanvas(640, 100),
      drawing = canvas.getContext("2d");
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, 640, 100);
    drawing.fillStyle = "black";
    drawing.font = "44px Arial";
    drawing.fillText("HELLO BACKEND 123", 15, 65);
    const dataUrl = canvas.toDataURL("image/png");
    const module = path
      .resolve("src/background-runtime/context/ocr.ts")
      .replaceAll("\\", "/");
    const script = `
    import { createRequire } from 'node:module';
    import { NodeTranscriptionOcr } from ${JSON.stringify(module)};
    const addon=createRequire(import.meta.url)(${JSON.stringify(path.join(app, "native-runtime/knowledge-addon.node"))});
    const probe=new addon.ImageCaptureRuntime();
    try { await probe.run('check_native_ocr_availability','{}'); }
    catch(error) { console.log(JSON.stringify({unavailable:String(error)})); process.exit(0); }
    finally { probe.cancel(); }
    const owner=new NodeTranscriptionOcr(${JSON.stringify(root)},${JSON.stringify(app)});
    const unexpected=()=>{throw Error('Unexpected model or bitmap call')};
    const scope=owner.createScope({sendRequest:unexpected,getProfileById:unexpected,getImageDimensions:unexpected,resizeImage:unexpected,logger:console});
    const block={id:'one',imageId:'asset',dataUrl:${JSON.stringify(dataUrl)},canvas:null,startY:0,endY:100,width:640,height:100};
    try {
      const results=[];
      for(let i=0;i<2;i++)results.push(await scope.runOcr([block],{type:'native',name:'Native'}));
      console.log(JSON.stringify({results}));
    } finally { await scope.dispose(); await owner.shutdown(); }
  `;
    const { stdout } = await promisify(execFile)("bun", ["-e", script], {
      windowsHide: true,
      timeout: 75000,
      maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(stdout);
    if (result.unavailable) {
      context.skip(result.unavailable);
      return;
    }
    expect(result.results).toHaveLength(2);
    for (const value of result.results)
      expect(value).toMatchObject([
        { status: "success", text: "HELLO BACKEND 123" },
      ]);
  },
  90000
);

function durableOwner(state: ReturnType<typeof owner>) {
  return (taskOwner = new ChatTranscriptionTasks(root, state.runtime, {
    getAssetById: async (id) =>
      (await assets.run("get_asset_by_id", { assetId: id })) as Asset | null,
    publishTranscriptionResult: (reference) =>
      state.handler({
        type: "host-request",
        id: 1,
        method: "context.assets.publishTranscription",
        params: reference,
      }) as Promise<Asset>,
  }));
}
it("publishes a durable terminal failure through the real catalog and rejects mixed success/failure references", async () => {
  const input = await importAudio();
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({
      modelIdentifier: "profile:saved",
      maxRetries: 0,
      executionDelay: 0,
    })
  );
  const state = owner(async () => {
      throw Error("recognition unavailable");
    }),
    tasks = durableOwner(state);
  const receipt = await tasks.admit({
    operationId: "failed-audio",
    assetId: input.id,
  });
  expect(await tasks.wait(receipt.id)).toMatchObject({
    status: "error",
    attempts: 1,
    error: "recognition unavailable",
  });
  const reopened = new AssetManager({
    root,
    emit,
    trashItem: vi.fn(),
    inspectMedia: async () => ({ metadata: {} }),
  });
  const stored = (await reopened.run("get_asset_by_id", {
    assetId: input.id,
  })) as Asset;
  expect(stored.metadata?.derived?.transcription).toMatchObject({
    error: "recognition unavailable",
    updatedAt: expect.any(String),
  });
  for (const extra of [
    { path: null },
    { error: null },
    { path: `derived/audio/2026/${input.id}/transcription.md` },
    { provider: "model" },
    { error: "" },
    { error: "x".repeat(4097) },
    { key: "other" },
  ]) {
    await expect(
      state.handler({
        type: "host-request",
        id: 2,
        method: "context.assets.publishTranscription",
        params: {
          assetId: input.id,
          updatedAt: new Date().toISOString(),
          error: "failed",
          ...extra,
        },
      })
    ).rejects.toThrow();
  }
});
it("preserves a newer user result when a durable outcome publication arrives late", async () => {
  const input = await importAudio(),
    state = owner(async () => ({ content: "done" }));
  const future = {
    updatedAt: "2028-01-01T00:00:00.000Z",
    provider: "manual",
    path: transcriptionResultPath(input),
  };
  await assets.run("update_asset_derived_data", {
    assetId: input.id,
    key: "transcription",
    data: future,
  });
  for (const outcome of [
    { error: "late failure" },
    { path: future.path, provider: "late model" },
  ]) {
    const published = (await state.handler({
      type: "host-request",
      id: 2,
      method: "context.assets.publishTranscription",
      params: {
        assetId: input.id,
        updatedAt: "2026-11-08T00:00:00.000Z",
        ...outcome,
      },
    })) as Asset;
    expect(published.metadata?.derived?.transcription).toEqual(future);
  }
});
it("retries production transcription with the accepted configuration and keeps its durable task identity", async () => {
  const input = await importAudio();
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({
      modelIdentifier: "profile:saved",
      maxRetries: 1,
      executionDelay: 0,
      enableRepetitionDetection: false,
    })
  );
  let calls = 0;
  const state = owner(async (request) => {
    expect(request.modelId).toBe("saved");
    if (calls++ === 0) {
      await fs.writeFile(
        path.join(root, "transcription/config.json"),
        JSON.stringify({ modelIdentifier: "profile:override", maxRetries: 0 })
      );
      throw Error("transient");
    }
    return { content: "durable transcript" };
  });
  const tasks = durableOwner(state),
    receipt = await tasks.admit({
      operationId: "retried-audio",
      assetId: input.id,
    });
  const completed = await tasks.wait(receipt.id);
  expect(completed).toMatchObject({
    status: "completed",
    attempts: 2,
    id: receipt.id,
  });
  expect(
    await fs.readFile(path.join(assetRoot, completed.resultPath!), "utf8")
  ).toBe("durable transcript");
  expect(
    ((await assets.run("get_asset_by_id", { assetId: input.id })) as Asset)
      .metadata?.derived?.transcription?.provider
  ).toBe("profile:saved");
});
it("recovers a successful publication after restart without another recognition request", async () => {
  const input = await importAudio();
  let offline = true;
  const publicationAttempted = gate();
  const state = owner(async () => ({ content: "already recognized" }), {
    beforePublish: async () => {
      if (offline) {
        publicationAttempted.resolve();
        throw Error("catalog unavailable");
      }
    },
  });
  let tasks = durableOwner(state);
  const receipt = await tasks.admit({
    operationId: "publish-recovery",
    assetId: input.id,
  });
  await publicationAttempted.promise;
  expect(await tasks.get(receipt.id)).toMatchObject({
    status: "publishingSuccess",
    attempts: 1,
  });
  // Shutdown drains the failed acknowledgement and leaves the publication durable.
  await tasks.shutdown();
  offline = false;
  tasks = durableOwner(state);
  expect(await tasks.wait(receipt.id)).toMatchObject({
    status: "completed",
    attempts: 1,
  });
  expect(state.sendRequest).toHaveBeenCalledTimes(1);
  const reopened = new AssetManager({
    root,
    emit,
    trashItem: vi.fn(),
    inspectMedia: async () => ({ metadata: {} }),
  });
  const stored = (await reopened.run("get_asset_by_id", {
    assetId: input.id,
  })) as Asset;
  expect(
    await fs.readFile(
      path.join(assetRoot, stored.metadata!.derived!.transcription!.path!),
      "utf8"
    )
  ).toBe("already recognized");
});
it("drains an admitted successful publication when cancellation and shutdown race its acknowledgement", async () => {
  const input = await importAudio(),
    entered = gate(),
    release = gate();
  const state = owner(
    async () => ({ content: "retained after cancellation" }),
    {
      beforePublish: async () => {
        entered.resolve();
        await release.promise;
      },
    }
  );
  const tasks = durableOwner(state);
  const receipt = await tasks.admit({
    operationId: "publish-cancel",
    assetId: input.id,
  });
  await entered.promise;
  expect(await tasks.get(receipt.id)).toMatchObject({
    status: "publishingSuccess",
  });
  await expect(
    tasks.admit({ operationId: "competing", assetId: input.id })
  ).rejects.toThrow("已有转写任务");
  const cancelled = tasks.cancel(receipt.id).catch((error) => {
    expect(String(error)).toMatch(/正在退出/);
  });
  const closed = tasks.shutdown();
  let drained = false;
  void closed.then(() => {
    drained = true;
  });
  await new Promise((done) => setTimeout(done, 20));
  expect(drained).toBe(false);
  release.resolve();
  // Cancellation can finish before shutdown closes the journal, or report that the owner is closing.
  await cancelled.catch((error) => {
    expect(String(error)).toMatch(/正在退出/);
  });
  await closed;
  const recovered = durableOwner(state);
  expect(await recovered.wait(receipt.id)).toMatchObject({
    status: "completed",
    attempts: 1,
  });
  expect(state.sendRequest).toHaveBeenCalledTimes(1);
});

it("resolves a saved plugin extension in the backend image pipeline and publishes its OCR transcript", async () => {
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: new Uint8Array(pngFixture(20, 20, () => [0, 0, 0, 255]).buffer),
    originalName: "plugin-image.png",
    options: { generateThumbnail: false },
  })) as Asset;
  const pluginOcr: PluginOcrRunner = vi.fn(async (images) =>
    images.map((image) => ({
      blockId: image.id,
      imageId: image.groupId ?? image.id,
      text: "plugin transcript",
      status: "success" as const,
    }))
  );
  const state = owner(async () => ({ content: "unused" }), {
    raster: true,
    pluginOcr,
    extensions: [
      {
        id: "ocr:primary",
        pluginId: "ocr",
        contributionId: "primary",
        pluginName: "OCR",
        name: "OCR",
        method: "submit",
        modelProfiles: [{ id: "mobile", name: "Mobile" }],
        defaultModelProfile: "mobile",
        languages: [{ id: "en", name: "English" }],
        defaultLanguage: "en",
        enabled: true,
        broken: false,
      },
    ],
  });
  const result = await state.runtime.execute({
    assetId: asset.id,
    overrideConfig: {
      enableImageSlicer: false,
      image: {
        mode: "ocr",
        ocrEngineType: "plugin",
        ocrPluginExtensionId: "ocr:primary",
      },
    },
  });
  expect(pluginOcr).toHaveBeenCalledWith(
    expect.any(Array),
    {
      type: "plugin",
      pluginId: "ocr",
      contributionId: "primary",
      modelProfile: "mobile",
      language: "en",
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  expect(
    await fs.readFile(path.join(assetRoot, result.task.resultPath!), "utf8")
  ).toBe("plugin transcript");
  expect(state.sendRequest).not.toHaveBeenCalled();
});
