// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import type { Asset } from "../../types/asset-management";
import type { ChatAttachmentTextResult } from "../../shared/runtime/chat-attachment-text";
import { textCharacterCount } from "../../shared/chat/virtual-attachments";
let root: string,
  runtime: BackgroundRuntimeServices,
  assets: Map<string, Asset>;
let lookup: (id: string) => Promise<Asset | null>;
let assetRoot: () => Promise<string>;
const put = async (file: string, text: string | Uint8Array) => {
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(path.join(root, file), text);
};
const call = (method: string, payload: unknown) =>
  runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
const command = (extra: object = {}) => ({
  requestId: crypto.randomUUID(),
  assetIds: ["text"],
  purpose: "export",
  ...extra,
});
async function read(extra: object = {}) {
  const response = await call("chat.readAttachmentText", command(extra));
  expect(response.ok).toBe(true);
  if (!response.ok) throw Error(response.error?.message);
  return response.result as ChatAttachmentTextResult;
}
const asset = (
  id: string,
  name: string,
  extra: Partial<Asset> = {}
): Asset => ({
  id,
  name,
  path: name,
  type: "document",
  mimeType: "text/plain",
  size: 1,
  createdAt: "",
  sourceModule: "test",
  origins: [],
  ...extra,
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-attachment-text-"));
  assets = new Map();
  assetRoot = async () => path.join(root, "assets");
  lookup = async (id) => structuredClone(assets.get(id) ?? null);
  runtime = new BackgroundRuntimeServices(root, undefined, undefined, {
    runtimeRoot: root,
    getAssetRoot: () => assetRoot(),
    getAssetById: (id) => lookup(id),
    getLocalSecurity: async () => ({
      allowedDirectories: [],
      blackListRules: [],
      sandboxMode: "whitelist",
      maxFileSize: 1024 * 1024,
    }),
  });
  const saved = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "Fixture",
        type: "new-api",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture-not-returned"],
        models: [
          { id: "vision", name: "Vision", capabilities: { vision: true } },
        ],
      },
    ],
    saved.revision
  );
  assets.set("text", asset("text", "资料.txt"));
  await put("assets/资料.txt", "中文😀 original");
});
afterEach(async () => {
  await runtime.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
it("reads authoritative text and Office assets with shared formatting, fresh snapshots, and Unicode character-only responses", async () => {
  const zip = new JSZip();
  zip.file("ppt/slides/slide1.xml", "<a:t>Office 😀 material</a:t>");
  await put(
    "assets/slides.pptx",
    await zip.generateAsync({ type: "uint8array" })
  );
  assets.set(
    "slides",
    asset("slides", "slides.pptx", {
      mimeType:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    })
  );
  // Passive attachment reads remain available while unrelated pipeline/tokenizer configuration needs repair.
  await put("llm-chat/pipeline-settings.json", "{broken");
  await put("token-calculator/tokenizer-registry.json", "{broken");
  const result = await read({ assetIds: ["text", "slides"] });
  expect(result.texts.map((t) => t.assetId)).toEqual(["text", "slides"]);
  expect(result.texts[0].content).toBe(
    "\n[文件: 资料.txt]\n```\n中文😀 original\n```\n"
  );
  expect(result.texts[1].content).toContain("Office 😀 material");
  const measured = await read({
    assetIds: ["text", "slides"],
    purpose: "characters",
    modelId: "vision",
    profileId: "profile",
  });
  expect(measured).toEqual({
    texts: [],
    characterCount: result.texts.reduce(
      (sum, t) => sum + textCharacterCount(t.content),
      0
    ),
  });
  await put("assets/changed.txt", "Updated source");
  assets.set("text", asset("text", "changed.txt"));
  expect((await read()).texts[0].content).toContain("Updated source");
  expect(JSON.stringify(result)).not.toContain("fixture-not-returned");
});
it("applies model/depth policy for counts and includes saved transcription in export without starting media work", async () => {
  assets.set(
    "image",
    asset("image", "image.png", {
      type: "image",
      mimeType: "image/png",
      metadata: {
        derived: {
          transcription: {
            path: "image-transcription.txt",
            updatedAt: "2026-11-08",
          },
        },
      },
    })
  );
  await put("assets/image-transcription.txt", "Saved image text 😀");
  await put(
    "llm-chat/chat-settings.json",
    JSON.stringify({
      transcription: {
        enabled: true,
        strategy: "smart",
        smartPrioritizeTranscription: false,
        forceTranscriptionAfter: 2,
      },
    })
  );
  const binding = {
    assetIds: ["image"],
    purpose: "characters",
    modelId: "vision",
    profileId: "profile",
  };
  expect(await read({ ...binding, messageDepth: 0 })).toEqual({
    characterCount: 0,
    texts: [],
  });
  const exported = await read({ assetIds: ["image"] });
  expect(exported.texts).toEqual([
    { assetId: "image", content: "\n[转写: image.png]\nSaved image text 😀\n" },
  ]);
  expect(await read({ ...binding, messageDepth: 2 })).toEqual({
    characterCount: textCharacterCount(exported.texts[0].content),
    texts: [],
  });
  await put("assets/image-transcription.txt", "New saved transcription");
  expect((await read({ assetIds: ["image"] })).texts[0].content).toContain(
    "New saved transcription"
  );
});
it("rejects forged file metadata, unavailable identities and bindings, and asset-root escapes", async () => {
  for (const extra of [
    { assetIds: ["text", "text"] },
    { assets: [asset("forged", "../private.txt")] },
    { assetIds: ["../private.txt"] },
    { approvalGranted: true },
    { purpose: "characters" },
  ])
    expect(await call("chat.readAttachmentText", command(extra))).toMatchObject(
      { ok: false, error: { code: "INVALID_ARGUMENTS" } }
    );
  expect(
    await call("chat.readAttachmentText", command({ assetIds: ["missing"] }))
  ).toMatchObject({ ok: false, error: { code: "ASSET_NOT_FOUND" } });
  expect(
    await call(
      "chat.readAttachmentText",
      command({
        purpose: "characters",
        modelId: "removed",
        profileId: "profile",
      })
    )
  ).toMatchObject({ ok: false, error: { code: "ATTACHMENT_MODEL_CHANGED" } });
  await put("private.txt", "Must remain private");
  assets.set("escape", asset("escape", "../private.txt"));
  expect(
    await call("chat.readAttachmentText", command({ assetIds: ["escape"] }))
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
});
it("handles a character count and its cancellation in the same worker input batch", async () => {
  const request = command({
    purpose: "characters",
    modelId: "vision",
    profileId: "profile",
  });
  // No await between frames: the caller can cancel before the read starts IO.
  const pending = call("chat.readAttachmentText", request);
  const cancel = call("chat.cancelAttachmentText", {
    requestId: request.requestId,
  });
  expect(await cancel).toMatchObject({ ok: true, result: true });
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: "ATTACHMENT_READ_CANCELLED" },
  });
  // Let the worker surface any unhandled rejection before the next request.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect((await read(request)).characterCount).toBeGreaterThan(0);
});
it("bounds concurrent reads, cancels queued and running observers promptly, and drains physical work on shutdown", async () => {
  const releases: Array<() => void> = [];
  const entered = vi.fn();
  lookup = async (id) => {
    entered(id);
    await new Promise<void>((resolve) => releases.push(resolve));
    return structuredClone(assets.get(id) ?? null);
  };
  const pending = Array.from({ length: 5 }, (_, i) =>
    call("chat.readAttachmentText", command({ requestId: `read-${i}` }))
  );
  await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(4));
  expect(
    await call("chat.cancelAttachmentText", { requestId: "read-4" })
  ).toMatchObject({ ok: true, result: true });
  expect(await pending[4]).toMatchObject({
    ok: false,
    error: { code: "ATTACHMENT_READ_CANCELLED" },
  });
  expect(
    await call("chat.cancelAttachmentText", { requestId: "read-0" })
  ).toMatchObject({ ok: true, result: true });
  expect(await pending[0]).toMatchObject({
    ok: false,
    error: { code: "ATTACHMENT_READ_CANCELLED" },
  });
  expect(entered).toHaveBeenCalledTimes(4);
  let stopped = false;
  const stopping = runtime.shutdown().then(() => {
    stopped = true;
  });
  expect(stopped).toBe(false);
  expect(await call("chat.readAttachmentText", command())).toMatchObject({
    ok: false,
    error: { code: "RUNTIME_STOPPED" },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(stopped).toBe(false);
  // Observe cancellation before releasing physical reads; shutdown reaches owners asynchronously.
  expect((await Promise.all(pending)).every((result) => !result.ok)).toBe(true);
  releases.forEach((release) => release());
  await stopping;
  expect(stopped).toBe(true);
});

it("retains in-flight asset access after observer cancellation and drains it before shutdown", async () => {
  let release!: () => void;
  const entered = vi.fn();
  assetRoot = async () => {
    entered();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return path.join(root, "assets");
  };
  const pending = call(
    "chat.readAttachmentText",
    command({ requestId: "asset-access" })
  );
  try {
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    await call("chat.cancelAttachmentText", { requestId: "asset-access" });
    expect(await pending).toMatchObject({
      ok: false,
      error: { code: "ATTACHMENT_READ_CANCELLED" },
    });
    let stopped = false;
    const stopping = runtime.shutdown().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  } finally {
    release?.();
  }
});
