// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { textMessageParts } from "../src/shared/chat/content";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../src/shared/agents/types";
import {
  installRasterRuntimeFixture,
  pngFixture,
} from "./fixtures/raster-image";

// Exercise the actual Tauri initialization, CJS bundle and Bun native loader together.
it("assembles image bytes from custom assets with a namespaced Tauri runtime directory", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-tauri-context-"));
  const runtimeRoot = await installRasterRuntimeFixture();
  const customAssets = path.join(root, "custom assets 图片");
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<number | null> | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;
  try {
    await fs.mkdir(customAssets);
    await fs.mkdir(path.join(root, "app-settings"));
    await fs.writeFile(
      path.join(root, "app-settings/settings.json"),
      JSON.stringify({ customAssetPath: customAssets })
    );
    const fixture = pngFixture(20, 10, () => [17, 51, 102, 255]);
    await fs.writeFile(
      path.join(customAssets, "fixture.png"),
      new Uint8Array(fixture.buffer)
    );
    const seed = new BackgroundRuntimeServices(root);
    try {
      await seed.backend!.ready;
      const configuration = await seed.configuration!.load();
      await seed.configuration!.save(
        [
          {
            id: "profile",
            name: "Fixture",
            type: "new-api",
            enabled: true,
            baseUrl: "https://fixture.invalid",
            apiKeys: [],
            models: [
              { id: "vision", name: "Vision", capabilities: { vision: true } },
            ],
          },
        ],
        configuration.revision
      );
      await seed.backend!.agents.save({
        operationId: crypto.randomUUID(),
        expectedRevision: null,
        agent: {
          id: "agent",
          name: "Fixture",
          profileId: "profile",
          modelId: "vision",
          createdAt: "2026-12-01",
          parameters: {},
          greetings: [],
          toolCallConfig: {
            ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
            enabled: false,
          },
          extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
          presetMessages: [
            {
              id: "history",
              parentId: null,
              childrenIds: [],
              role: "system",
              content: [],
              type: "chat_history",
              status: "complete",
            },
          ],
        },
      });
      await seed.backend!.sessions.save({
        operationId: crypto.randomUUID(),
        expectedRevision: null,
        session: {
          id: "session",
          name: "Fixture",
          createdAt: "2026-12-01",
          updatedAt: "2026-12-01",
          messageCount: 1,
          rootNodeId: "user",
          activeLeafId: "user",
          history: [],
          historyIndex: -1,
          nodes: {
            user: {
              id: "user",
              parentId: null,
              childrenIds: [],
              role: "user",
              content: textMessageParts("Image fixture"),
              status: "complete",
            },
          },
        },
      });
    } finally {
      await seed.shutdown();
    }
    const bundle = path.join(root, "worker.cjs");
    await promisify(execFile)(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--outfile",
        bundle,
      ],
      { windowsHide: true, timeout: 30000 }
    );
    child = spawn("bun", [bundle], {
      env: {
        PATH: process.env.PATH ?? process.env.Path ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        AIO_BACKGROUND_INITIALIZE: "1",
        AIO_BACKGROUND_DATA_DIR: root,
        AIO_BACKGROUND_RUNTIME_ROOT: path.toNamespacedPath(runtimeRoot),
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr!.on("data", (chunk) => {
      stderr += chunk;
    });
    exited = new Promise((resolve, reject) => {
      child!.once("error", reject);
      child!.once("close", resolve);
    });
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let resolveReply!: (value: any) => void;
    const reply = new Promise<any>((resolve) => {
      resolveReply = resolve;
    });
    lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      const frame = JSON.parse(line);
      if (frame.type === "ready") resolveReady();
      if (frame.type === "response") resolveReply(frame.response);
      if (frame.type === "host-request")
        child!.stdin!.write(
          JSON.stringify({
            type: "host-response",
            id: frame.id,
            ok: true,
            result: [],
          }) + "\n"
        );
    });
    const send = (value: unknown) =>
      child!.stdin!.write(JSON.stringify(value) + "\n");
    send({
      type: "host-initialize",
      protocolVersion: 2,
      assetStorageEnabled: true,
      appVersion: "fixture",
    });
    await Promise.race([
      ready,
      exited.then((code) => {
        throw Error(`Worker exited ${code}: ${stderr}`);
      }),
    ]);
    send({
      protocolVersion: 2,
      id: "preview",
      method: "chat.previewContext",
      payload: {
        requestId: "preview",
        sessionId: "session",
        targetNodeId: "user",
        agent: { id: "agent" },
        pendingInput: {
          attachments: [
            {
              id: "image",
              name: "fixture.png",
              type: "image",
              mimeType: "image/png",
              path: "fixture.png",
              size: fixture.buffer.byteLength,
            },
          ],
        },
      },
    });
    const result = await Promise.race([
      reply,
      exited.then((code) => {
        throw Error(`Worker exited ${code}: ${stderr}`);
      }),
    ]);
    expect(result, stderr).toMatchObject({ ok: true });
    const media = result.result.finalMessages
      .flatMap((message: any) =>
        Array.isArray(message.content) ? message.content : []
      )
      .filter((part: any) => part.type === "image");
    expect(media).toHaveLength(1);
    expect(Buffer.from(media[0].imageBase64, "base64")).toEqual(
      Buffer.from(fixture.buffer)
    );
    const diagnostics = await fs.readFile(
      path.join(root, "logs/chat-context.log"),
      "utf8"
    );
    expect(
      diagnostics
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    ).toContainEqual(
      expect.objectContaining({
        processorId: "asset-resolver",
        details: expect.objectContaining({
          mediaPartCount: 1,
          readBytes: fixture.buffer.byteLength,
        }),
      })
    );
    send({ type: "shutdown" });
    expect(await exited, stderr).toBe(0);
  } finally {
    if (child && child.exitCode === null) child.kill();
    await exited?.catch(() => {});
    lines?.close();
    for (const [directory, prefix] of [
      [root, "aio-tauri-context-"],
      [runtimeRoot, "aio-raster-addon-"],
    ]) {
      if (
        path.dirname(directory) !== path.resolve(os.tmpdir()) ||
        !path.basename(directory).startsWith(prefix)
      )
        throw Error("Unsafe fixture cleanup");
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}, 45000);
