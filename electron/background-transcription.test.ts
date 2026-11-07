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
    raster?: boolean;
    capabilities?: LlmModelInfo["capabilities"];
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
