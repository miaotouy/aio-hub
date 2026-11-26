// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NodeTranscriptionOcr } from "../../background-runtime/context/ocr";
import { createCloudOcrRecognizer } from "../ocr/cloud";
import type { ImageBlock } from "../../shared/ocr/types";
import type { OcrProfile } from "../../shared/ocr/cloud";
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const block = (id = "one"): ImageBlock => ({
  id,
  imageId: "asset",
  canvas: null,
  dataUrl: "data:image/png;base64,AQID",
  startY: 0,
  endY: 20,
  width: 20,
  height: 20,
});
const ports = () => ({
  sendRequest: vi.fn(async () => ({ content: " recognized " })),
  getProfileById: vi.fn(() => undefined),
  getImageDimensions: vi.fn(async () => ({
    width: 20,
    height: 20,
    byteLength: 3,
  })),
  resizeImage: vi.fn(async (buffer: ArrayBuffer) => buffer),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
});
const profile = (extra: Partial<OcrProfile> = {}): OcrProfile => ({
  id: "ocr",
  name: "OCR",
  provider: "baidu",
  endpoint: "https://example.test/ocr",
  credentials: { apiKey: "key&+", apiSecret: "secret&+" },
  enabled: true,
  ...extra,
});
let root: string, owner: NodeTranscriptionOcr | undefined;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-ocr-owner-"));
});
afterEach(async () => {
  await owner?.shutdown();
  owner = undefined;
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-ocr-owner-")
  )
    throw Error("Unexpected fixture cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("reports the available Tesseract language files from the active runtime", async () => {
  const directory = path.join(root, "ocr-runtime/languages");
  await fs.mkdir(path.join(directory, "jpn.traineddata.gz"), {
    recursive: true,
  });
  await fs.writeFile(path.join(directory, "eng.traineddata.gz"), "en fixture");
  await fs.writeFile(path.join(directory, "README.md"), "not a language pack");
  owner = new NodeTranscriptionOcr(root, root);
  expect(await owner.listTesseractLanguages()).toEqual(["eng"]);
  await fs.writeFile(
    path.join(directory, "chi_sim.traineddata.gz"),
    "zh fixture"
  );
  expect(await owner.listTesseractLanguages()).toEqual(["chi_sim", "eng"]);
});
it("shares Baidu OAuth credentials and preserves URL/form encoding across recognition requests", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ words_result: [{ words: "first" }, { words: "second" }] })
  );
  fetch.mockImplementationOnce(async () =>
    Response.json({ access_token: "token+&", expires_in: 3600 })
  );
  const cloud = createCloudOcrRecognizer(fetch);
  expect(await cloud.recognize("a+/=", profile())).toBe("first\nsecond");
  expect(await cloud.recognize("b+/=", profile())).toBe("first\nsecond");
  expect(fetch).toHaveBeenCalledTimes(3);
  const auth = new URL(fetch.mock.calls[0][0]);
  expect(auth.searchParams.get("client_secret")).toBe("secret&+");
  const [url, init] = fetch.mock.calls[1];
  expect(new URL(url).searchParams.get("access_token")).toBe("token+&");
  expect(new URLSearchParams(String(init.body)).get("image")).toBe("a+/=");
  cloud.clear();
});
it("keeps custom credentials literal in templates and extracts array-indexed response text", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ result: [{ text: "custom text" }] })
  );
  const cloud = createCloudOcrRecognizer(fetch);
  const custom = profile({
    provider: "custom",
    apiRequest: {
      urlTemplate: "https://example.test/{{route}}",
      method: "POST",
      headers: { Authorization: "Bearer {{key}}" },
      bodyTemplate: '{"image":"{{imageBase64}}","key":"{{key}}"}',
      variables: [
        { key: "key", value: "$&$1$$", type: "string" },
        { key: "route", value: "ocr", type: "string" },
      ],
      resultPath: "result[0].text",
    },
  });
  expect(await cloud.recognize("AQID", custom)).toBe("custom text");
  expect(fetch).toHaveBeenCalledWith(
    "https://example.test/ocr",
    expect.objectContaining({
      headers: { Authorization: "Bearer $&$1$$" },
      body: '{"image":"AQID","key":"$&$1$$"}',
    })
  );
});
it("rejects oversized or malformed cloud responses without reflecting their content", async () => {
  const custom = profile({
    provider: "custom",
    apiRequest: {
      urlTemplate: "https://example.test",
      method: "GET",
      headers: {},
      bodyTemplate: "",
      variables: [],
      resultPath: "text",
    },
  });
  const cloud = createCloudOcrRecognizer(
    async () => new Response("secret-response-not-json")
  );
  await expect(cloud.recognize("AQID", custom)).rejects.toThrow("响应格式无效");
  const failing = createCloudOcrRecognizer(async () => {
    throw new Error("secret-bearing-url");
  });
  await expect(failing.recognize("AQID", custom)).rejects.toThrow(
    "服务连接失败"
  );
  const bounded = createCloudOcrRecognizer(
    async () => new Response("x".repeat(8 * 1024 * 1024 + 1))
  );
  await expect(bounded.recognize("AQID", custom)).rejects.toThrow("超过 8 MiB");
});
it("cancels an outstanding cloud body read and releases its stream", async () => {
  const started = gate(),
    cancelled = vi.fn();
  const cloud = createCloudOcrRecognizer(
    async () =>
      new Response(
        new ReadableStream({
          pull() {
            started.resolve();
          },
          cancel: cancelled,
        })
      )
  );
  const controller = new AbortController();
  const work = cloud.recognize("AQID", profile(), controller.signal);
  const rejected = expect(work).rejects.toThrow();
  await started.promise;
  controller.abort();
  await rejected;
  expect(cancelled).toHaveBeenCalledTimes(1);
});
it("drains cancelled native readiness before releasing the scope and isolates the next run", async () => {
  const started = gate(),
    release = gate();
  let count = 0;
  const cancels: ReturnType<typeof vi.fn>[] = [];
  owner = new NodeTranscriptionOcr(root, root, undefined, undefined, () => ({
    ImageCaptureRuntime: class {
      index = count++;
      cancel = vi.fn();
      constructor() {
        cancels.push(this.cancel);
      }
      async run(command: string) {
        if (command === "check_native_ocr_availability") {
          if (this.index === 0) {
            started.resolve();
            await release.promise;
          }
          return "{}";
        }
        return JSON.stringify({ text: " native text ", confidence: 0.9 });
      }
    },
  }));
  const scope = owner.createScope(ports());
  const controller = new AbortController();
  const work = scope.runOcr(
    [block()],
    { type: "native", name: "Native" },
    { signal: controller.signal }
  );
  const rejected = expect(work).rejects.toThrow();
  await started.promise;
  controller.abort();
  expect(cancels[0]).toHaveBeenCalled();
  let settled = false;
  void work.catch(() => {
    settled = true;
  });
  await new Promise((done) => setTimeout(done, 10));
  expect(settled).toBe(false);
  release.resolve();
  await rejected;
  expect(
    await scope.runOcr([block("next")], { type: "native", name: "Native" })
  ).toMatchObject([
    { blockId: "next", status: "success", text: "native text" },
  ]);
  await scope.dispose();
  expect(cancels[1]).toHaveBeenCalled();
});
it("bounds Tesseract children, cancels queued work and waits for active process cleanup", async () => {
  await fs.mkdir(path.join(root, "ocr-runtime/languages"), { recursive: true });
  await fs.writeFile(
    path.join(root, "ocr-runtime/languages/eng.traineddata.gz"),
    "fixture"
  );
  const started = gate(),
    release = gate();
  const run = vi.fn(
    async (
      _file: string,
      _args: string[],
      options: { signal?: AbortSignal }
    ) => {
      if (run.mock.calls.length === 2) started.resolve();
      await release.promise;
      options.signal?.throwIfAborted();
      return { stdout: '[{"text":"ok"}]', stderr: "", exitCode: 0 };
    }
  );
  owner = new NodeTranscriptionOcr(root, root, undefined, run);
  const scope = owner.createScope(ports()),
    controller = new AbortController();
  const config = {
    type: "tesseract" as const,
    name: "Tesseract",
    language: "eng",
    concurrency: 1,
  };
  const active = [
    scope.runOcr([block()], config),
    scope.runOcr([block()], config),
  ];
  const activeResults = Promise.allSettled(active);
  await started.promise;
  const queued = scope.runOcr([block()], config, { signal: controller.signal });
  const rejected = expect(queued).rejects.toThrow();
  controller.abort();
  await rejected;
  expect(run).toHaveBeenCalledTimes(2);
  let disposed = false;
  const disposal = scope.dispose().then(() => {
    disposed = true;
  });
  await new Promise((done) => setTimeout(done, 10));
  expect(disposed).toBe(false);
  release.resolve();
  await disposal;
  expect(
    (await activeResults).every((result) => result.status === "rejected")
  ).toBe(true);
  expect(run.mock.calls[0][2]).toMatchObject({
    ownedProcessTree: true,
    inheritEnv: false,
  });
});
it("confines Tesseract language names before process launch", async () => {
  const run = vi.fn();
  owner = new NodeTranscriptionOcr(root, root, undefined, run);
  const scope = owner.createScope(ports());
  await expect(
    scope.runOcr([block()], {
      type: "tesseract",
      name: "OCR",
      language: "../secret",
    })
  ).rejects.toThrow("语言");
  expect(run).not.toHaveBeenCalled();
});

it("drains admitted parallel recognition when a progress observer fails", async () => {
  const entered = gate(),
    first = gate(),
    second = gate();
  const requests = ports();
  let count = 0;
  requests.sendRequest.mockImplementation(async () => {
    if (count++ === 0) await first.promise;
    else {
      entered.resolve();
      await second.promise;
    }
    return { content: "recognized" };
  });
  owner = new NodeTranscriptionOcr(root, root);
  const scope = owner.createScope(requests);
  const work = scope.runOcr(
    [block("one"), block("two")],
    {
      type: "vlm",
      name: "VLM",
      profileId: "profile",
      modelId: "vision",
      prompt: "Read",
      concurrency: 2,
    },
    {
      onProgress(results) {
        if (results.some((value) => value.status === "success"))
          throw Error("observer failed");
      },
    }
  );
  let settled = false;
  void work.catch(() => {
    settled = true;
  });
  const rejected = expect(work).rejects.toThrow("observer failed");
  await entered.promise;
  first.resolve();
  await new Promise((done) => setTimeout(done, 10));
  expect(settled).toBe(false);
  let disposed = false;
  const disposal = scope.dispose().then(() => {
    disposed = true;
  });
  await new Promise((done) => setTimeout(done, 10));
  expect(disposed).toBe(false);
  second.resolve();
  await Promise.all([rejected, disposal]);
});
it("uses the shared plugin OCR runner for attachment images and drains it before releasing its scope", async () => {
  const started = gate(),
    release = gate();
  let active: AbortSignal | undefined;
  const plugin = vi.fn(async (_images, _config, options) => {
    active = options.signal;
    started.resolve();
    await release.promise;
    options.signal.throwIfAborted();
    return [
      {
        blockId: "one",
        imageId: "asset",
        text: "plugin text",
        status: "success" as const,
      },
    ];
  });
  owner = new NodeTranscriptionOcr(
    root,
    root,
    undefined,
    undefined,
    undefined,
    plugin
  );
  const scope = owner.createScope(ports());
  const work = scope.runOcr([block()], {
    type: "plugin",
    pluginId: "ocr",
    contributionId: "primary",
  });
  const rejected = expect(work).rejects.toThrow();
  await started.promise;
  let disposed = false;
  const disposal = scope.dispose().then(() => {
    disposed = true;
  });
  expect(active?.aborted).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(disposed).toBe(false);
  expect(plugin.mock.calls[0][0]).toMatchObject([
    { id: "one", groupId: "asset", dataUrl: "data:image/png;base64,AQID" },
  ]);
  release.resolve();
  await rejected;
  await disposal;
});
