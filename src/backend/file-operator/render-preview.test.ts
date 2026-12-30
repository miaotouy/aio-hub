// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import { openWorkspaceDirectory } from "../../background-runtime/host/tool-work-directory";
import type { Asset } from "../../types/asset-management";
import type { ToolArguments } from "../../shared/runtime/tools";
import {
  deliverPreviewArtifacts,
  type PreviewSnapshot,
} from "../chat/preview-artifacts";
import {
  ToolRuntimeError,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
import type { RenderPreviewPorts } from "./render-preview";
import { createFileOperatorTool } from "./runtime";

let root: string,
  workspace: string,
  policy: ContextFilePolicy,
  service: ToolService;
let context: ToolCallContext, controller: AbortController;
const snapshots = new Map<string, PreviewSnapshot>();
const capture = vi.fn<RenderPreviewPorts["capture"]>();
const captureAppearance =
  vi.fn<NonNullable<RenderPreviewPorts["captureAppearance"]>>();
const readAgentImage =
  vi.fn<NonNullable<RenderPreviewPorts["readAgentImage"]>>();
const recheckAgentImages =
  vi.fn<NonNullable<RenderPreviewPorts["recheckAgentImages"]>>();
const asset = (id: string): Asset => ({
  id,
  type: "image",
  name: `${id}.png`,
  path: `images/${id}.png`,
  size: 3,
  sourceModule: "llm-chat",
  mimeType: "image/png",
  createdAt: new Date().toISOString(),
  origins: [],
});
const getAsset = vi.fn(async (id: string) => asset(id));
const write = (name: string, content: string) =>
  fs.writeFile(path.join(workspace, name), content);
const call = (file: string, args: ToolArguments = {}) =>
  service.methods
    .find((m) => m.metadata.name === "render_preview")!
    .invoke({ path: file, ...args }, context);
const marker = (file: string) => `【embed::workspace:${file}】`;
const data = (text: string) =>
  `data:image/png;base64,${Buffer.from(text).toString("base64")}`;

beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-preview-"))
  );
  workspace = await openWorkspaceDirectory(root, "chat");
  await fs.mkdir(path.join(workspace, "scene"));
  controller = new AbortController();
  context = {
    chatSessionId: "chat",
    chatGenerationId: "generation",
    taskId: "task",
    signal: controller.signal,
    settings: {},
    referenceMediaAssetIds: ["photo"],
    requestApproval: vi.fn(async () => {}),
    reportProgress() {},
  };
  policy = {
    sandboxMode: "whitelist",
    allowedDirectories: [root],
    blackListRules: [],
    maxFileSize: 1024,
  };
  snapshots.clear();
  capture
    .mockReset()
    .mockImplementation(async ({ width }) => ({ width: width ?? 620 }));
  getAsset.mockClear();
  captureAppearance.mockReset();
  readAgentImage.mockReset();
  recheckAgentImages.mockReset();
  service = createFileOperatorTool(root, {
    loadPolicy: async () => structuredClone(policy),
    renderPreview: {
      capture,
      captureAppearance,
      readAgentImage,
      recheckAgentImages,
      bind(snapshot) {
        snapshots.set(snapshot.path, snapshot);
      },
      hasPreview: (file) => snapshots.has(file),
      assetMedia: {
        getAsset,
        resolveAssetPath: async (relative) => path.join(root, relative),
      },
    },
  });
});
afterEach(async () => {
  await service.dispose?.();
  if (
    path.basename(root).startsWith("aio-preview-") &&
    path.dirname(root) === (await fs.realpath(os.tmpdir()))
  )
    await fs.rm(root, { recursive: true, force: true });
});

it("delivers only marked successful versions, using the captured bytes after workspace edits", async () => {
  const file = "scene/卡片 v1.html";
  const source = `![立绘](workspace:scene/a%20b.png)\n<img src="workspace:scene/a%20b.png">\n[打开原图](workspace:scene/a%20b.png)\n\`![示例](workspace:missing.png)\``;
  await write(file, source);
  await write("scene/a b.png", "v1");
  await write("draft.md", "![草稿](workspace:scene/a%20b.png)");
  await call("draft.md");
  await write("scene/a b.png", "v2");
  capture.mockResolvedValueOnce({ width: 388, warnings: ["字体加载超时"] });
  expect(await call(file, { width: 390 })).toEqual({
    mode: "message",
    width: 388,
    embed: marker(file),
    warnings: ["字体加载超时"],
  });
  expect(capture.mock.calls[1][0]).toEqual({
    path: file,
    mode: "message",
    width: 390,
    source: source
      .replace("workspace:scene/a%20b.png", data("v2"))
      .replace("workspace:scene/a%20b.png", data("v2")),
  });
  await write(file, "新版");
  await write("scene/a b.png", "v3");
  capture.mockRejectedValueOnce(new Error("取图失败"));
  await expect(call(file)).rejects.toThrow(/取图失败.*上次成功预览/);
  const save = vi.fn(async (bytes: ArrayBuffer) =>
    asset(Buffer.from(bytes).toString())
  );
  const text = `~~~\n${marker("draft.md")}\n~~~\n\n${marker(file)}\n${marker("missing.md")}\n${marker(file)}`;
  const result = await deliverPreviewArtifacts(text, snapshots, save);
  expect(save).toHaveBeenCalledTimes(1);
  expect(result.assets.map((a) => a.id)).toEqual(["v2"]);
  expect(result.artifacts).toEqual([
    {
      path: file,
      mode: "message",
      source: source
        .replace("workspace:scene/a%20b.png", "【file::v2】")
        .replace("workspace:scene/a%20b.png", "【file::v2】"),
    },
  ]);
});

it("previews role images in mixed content, CSS and standalone pages and retains the viewed version", async () => {
  const ref = "agent-asset://self/faces/探头";
  const external = "agent-asset://source01/faces/探头";
  const legacy = "agent-asset://faces/探头.png";
  readAgentImage.mockImplementation(async (address) => {
    if (address === external)
      return {
        mimeType: "image/png",
        extension: "png",
        bytes: Buffer.from("source"),
      };
    if (address !== ref && address !== `${ref}.png`) throw new Error("missing");
    return {
      mimeType: "image/png",
      extension: "png",
      bytes: Buffer.from("owl"),
    };
  });
  const text = `<div style="background:url('${ref}')">\n\n![表情](${ref})\n\n<img src="${legacy}"></div>`;
  await write("owl.md", text);
  await call("owl.md");
  const shot = capture.mock.calls[0][0];
  expect(shot.cssImages).toEqual([data("owl")]);
  expect(shot.source).toContain(`![表情](${data("owl")})`);
  expect(shot.source).toContain(`<img src="${data("owl")}">`);
  const save = vi.fn(async () => asset("saved"));
  const { artifacts } = await deliverPreviewArtifacts(
    marker("owl.md"),
    snapshots,
    save
  );
  expect(artifacts[0].source).toContain("![表情](【file::saved】)");
  expect(artifacts[0].cssImages).toEqual(shot.cssImages);
  expect(save).toHaveBeenCalledOnce();
  await write(
    "owl.html",
    `<!DOCTYPE html><img src="${external}"><img src="${external}2">`
  );
  expect(await call("owl.html")).toMatchObject({
    mode: "interactive",
    warnings: [expect.stringContaining(`${external}2`)],
  });
  expect(capture.mock.calls[1][0].source).toBe(
    `<!DOCTYPE html><img src="${data("source")}"><img src="data:,">`
  );
});

it("withholds captured bytes when a role image is revoked during preview assembly", async () => {
  const ref = "agent-asset://source01/faces/探头";
  await write("owl.md", `![表情](${ref})`);
  readAgentImage.mockResolvedValueOnce({
    mimeType: "image/png",
    extension: "png",
    bytes: Buffer.from("owl"),
  });
  recheckAgentImages.mockRejectedValueOnce(
    new ToolRuntimeError("AGENT_IMAGE_ACCESS_DENIED", "角色图片不可访问")
  );
  await expect(call("owl.md")).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
  expect(capture).not.toHaveBeenCalled();
  expect(snapshots.size).toBe(0);
});

it("freezes CSS workspace backgrounds in style attributes and style blocks", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>`;
  const source = `<style>/* url(workspace:missing.png) */
.card { background-image: url(workspace:dusk.svg) }
.card::before { content: "url(workspace:label.png)" }</style>
<div style="background: #292844 url('workspace:dusk.svg') no-repeat right bottom;"></div>
<script>const example = "url(workspace:ignored.png)"</script>`;
  await write("dusk.svg", svg);
  await write("evening.html", source);
  expect(await call("evening.html")).not.toHaveProperty("warnings");
  const preview = capture.mock.calls[0][0];
  expect(preview.cssImages).toEqual([
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  ]);
  expect(preview.source).toBe(
    source.replace(
      /url\('?workspace:dusk\.svg'?\)/g,
      "var(--aio-preview-image-0)"
    )
  );
  await write("dusk.svg", "changed");
  const result = await deliverPreviewArtifacts(
    marker("evening.html"),
    snapshots,
    vi.fn()
  );
  expect(result.artifacts).toEqual([preview]);
});

it("shares workspace image snapshots and missing-image warnings across URL spellings", async () => {
  const file = "scene/晚霞 (01).svg";
  const encoded = "scene/%E6%99%9A%E9%9C%9E%20%2801%29.svg";
  const refs = [file, encoded, file, encoded, file];
  const source = refs
    .map(
      (ref) => `<i style="background:url(&quot;workspace:${ref}&quot;)"></i>`
    )
    .join("");
  await write("mixed.html", source);
  expect(await call("mixed.html")).toMatchObject({
    warnings: [expect.stringContaining(file)],
  });
  await write(file, "<svg/>");
  expect(await call("mixed.html")).not.toHaveProperty("warnings");
  const preview = capture.mock.calls[1][0];
  expect(preview.cssImages).toHaveLength(1);
  expect(preview.source.match(/var\(--aio-preview-image-0\)/g)).toHaveLength(5);
  const saved = await deliverPreviewArtifacts(
    marker("mixed.html"),
    snapshots,
    vi.fn()
  );
  expect(saved.artifacts).toEqual([preview]);
});

it("decodes workspace paths once and keeps invalid escapes distinct from literal percent names", async () => {
  await write("%ZZ.png", "percent");
  await write("%20.png", "encoded");
  await write(
    "literal.md",
    "![bad](workspace:%ZZ.png)\n![ok](workspace:%25ZZ.png)\n![once](workspace:%2520.png)"
  );
  expect(await call("literal.md")).toMatchObject({
    warnings: [expect.stringContaining("workspace:%ZZ.png")],
  });
  expect(capture.mock.calls[0][0].source).toBe(
    `![bad](data:,)\n![ok](${data("percent")})\n![once](${data("encoded")})`
  );
});

it("reads entity-quoted CSS paths at their original HTML offsets", async () => {
  const quotes = ["&quot;", "&#34;", "&#39;", "&#x22;", "&apos;"];
  const html = quotes
    .map(
      (q) =>
        `<i style="background:url(${q}workspace:a (1).png${q}) center"></i>`
    )
    .join("");
  await write("a (1).png", "abc");
  await write("auto.html", `<!doctype html>${html}`);
  await call("auto.html");
  expect(capture.mock.calls[0][0].source).toBe(
    `<!doctype html>` +
      `<i style="background:url(${data("abc")}) center"></i>`.repeat(
        quotes.length
      )
  );
});

it("keeps interactive pages and SVG self-contained and preserves an explicit mode", async () => {
  await write("a.png", "abc");
  const page = `\uFEFF  <!DOCTYPE HTML><script>const t = '<img src="workspace:x.png">'</script><img src='workspace:a.png'>`;
  const svg = `<svg><image xlink:href="workspace:a.png"/></svg>`;
  await write("page.html", page);
  await write("map.SVG", svg);
  await write("snippet.html", "<p>卡片</p>");
  for (const file of ["page.html", "map.SVG", "snippet.html"]) await call(file);
  await call("snippet.html", { mode: "interactive" });
  expect(capture.mock.calls.map(([req]) => req.mode)).toEqual([
    "interactive",
    "svg",
    "message",
    "interactive",
  ]);
  const save = vi.fn();
  const { artifacts } = await deliverPreviewArtifacts(
    [...snapshots.keys()].map(marker).join("\n"),
    snapshots,
    save
  );
  expect(artifacts).toEqual(
    capture.mock.calls.filter((_, i) => i !== 2).map(([req]) => req)
  );
  expect(artifacts[0].source).toBe(
    page.slice(1).replace("workspace:a.png", data("abc"))
  );
  expect(artifacts[1].source).toBe(svg.replace("workspace:a.png", data("abc")));
  expect(save).not.toHaveBeenCalled();
});

it("uses only authorized message images and freezes failed resources instead of rereading later", async () => {
  await fs.mkdir(path.join(root, "images"));
  await fs.writeFile(path.join(root, "images/photo.png"), "abc");
  await write(
    "a.md",
    `![a](【file::photo】)\n![b](【file::other】)\n![c](workspace:%2e%2e/trap.png)\n![d](appdata://images/photo.png)\n![e](workspace:blocked.png)`
  );
  await write("blocked.png", "private");
  policy.blackListRules = [
    { type: "block", path: path.join(workspace, "blocked.png") },
  ];
  const receipt = await call("a.md");
  expect(receipt).toMatchObject({
    width: 620,
    warnings: [
      expect.stringContaining("other"),
      expect.stringContaining("trap.png"),
      expect.stringContaining("blocked.png"),
    ],
  });
  expect(getAsset.mock.calls.map(([id]) => id)).not.toContain("other");
  expect(capture.mock.calls[0][0].source).toBe(
    `![a](${data("abc")})\n![b](data:,)\n![c](data:,)\n![d](${data("abc")})\n![e](data:,)`
  );
  const save = vi.fn();
  const { artifacts, assets } = await deliverPreviewArtifacts(
    marker("a.md"),
    snapshots,
    save
  );
  expect(assets.map((a) => a.id)).toEqual(["photo"]);
  expect(artifacts[0].source).toBe(
    "![a](【file::photo】)\n![b](data:,)\n![c](data:,)\n![d](【file::photo】)\n![e](data:,)"
  );
  expect(save).not.toHaveBeenCalled();
});

it("keeps both entry and image reads inside the session even when a broader directory is allowed", async () => {
  const outside = path.join(root, "allowed");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.png"), "private");
  await fs.symlink(
    outside,
    path.join(workspace, "alias"),
    process.platform === "win32" ? "junction" : "dir"
  );
  for (const file of [
    "../allowed/secret.png",
    "alias/secret.png",
    path.join(outside, "secret.png"),
    "c:/tmp/x",
    "\\host\\a.md",
  ])
    await expect(call(file)).rejects.toMatchObject({
      code: "INVALID_FILE_PATH",
    });
  await write("a.md", "![a](workspace:alias/secret.png)");
  await call("a.md");
  expect(capture.mock.calls.map(([req]) => req.source)).toEqual([
    "![a](data:,)",
  ]);
  context = { ...context, chatSessionId: undefined };
  await expect(call("a.md")).rejects.toMatchObject({
    code: "REFERENCE_CHAT_REQUIRED",
  });
});

it("honors approval and cancellation before binding, and rejects invalid rendering parameters", async () => {
  await write("a.md", "ok");
  const invalid: ToolArguments[] = [
    { width: 0 },
    { width: 1.5 },
    { mode: "page" },
  ];
  for (const args of invalid)
    await expect(call("a.md", args)).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  policy.blackListRules = [{ type: "approve", path: workspace }];
  capture.mockImplementationOnce(async () => {
    controller.abort();
    return { width: 560 };
  });
  await expect(call("a.md")).rejects.toMatchObject({ name: "AbortError" });
  expect(context.requestApproval).toHaveBeenCalledOnce();
  expect(snapshots.size).toBe(0);
});

it("previews a draft through the caller's image access without publishing it as a chat artifact", async () => {
  const source = "aio-asset:/default/moon";
  const avatar = "aio-asset:/default/portrait";
  const missing = "aio-asset://other/private/star";
  const book = {
    activeId: "night",
    profiles: [
      {
        id: "night",
        name: "夜读",
        layers: [
          {
            id: "moon",
            slot: "input.top",
            source,
            variants: { readingHistory: { visible: false } },
          },
        ],
        css: `.chat-topbar { background-image: url("${missing}") }`,
        avatars: { topbar: { tool: avatar } },
      },
    ],
  };
  await write("draft.json", JSON.stringify(book));
  readAgentImage.mockImplementation(async (ref) => {
    if (ref === missing)
      throw new ToolRuntimeError("AGENT_IMAGE_ACCESS_DENIED", "private");
    return {
      bytes: Buffer.from(ref === avatar ? "face" : "moon"),
      mimeType: "image/png",
      extension: "png",
    };
  });
  captureAppearance.mockResolvedValue(["字体加载超时"]);
  const options = {
    mode: "appearance",
    width: 560,
    activity: "tool",
    interactions: ["readingHistory"],
  };
  expect(await call("draft.json", options)).toEqual({
    ...options,
    unresolved: [missing],
    warnings: ["字体加载超时"],
  });
  expect(captureAppearance).toHaveBeenCalledWith(
    {
      book,
      activity: "tool",
      interactions: ["readingHistory"],
      images: { [source]: data("moon"), [avatar]: data("face") },
    },
    560,
    context
  );
  expect(snapshots.size).toBe(0);
  recheckAgentImages.mockRejectedValueOnce(
    new ToolRuntimeError("AGENT_IMAGE_ACCESS_DENIED", "changed")
  );
  await expect(call("draft.json", options)).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
  expect(captureAppearance).toHaveBeenCalledOnce();
});
