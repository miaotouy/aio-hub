// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer, type Server } from "node:http";
import { beforeEach, afterEach, expect, it } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { createNodeLlmTransport } from "../src/background-runtime/host/network/node-transport";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
import type { MediaProgressUpdate } from "../src/llm-apis/types";
let root: string,
  origin: string,
  server: Server,
  runtime: BackgroundRuntimeServices;
let mode:
  | "success"
  | "reject-create"
  | "fail-poll"
  | "hold-poll"
  | "hold-content"
  | "hold-job";
const binary = Buffer.alloc(300_001, 177);
const seen: Array<{
  path: string;
  method: string;
  body: any;
  authorization?: string;
  key?: string;
}> = [];
const polls = new Map<string, number>();
const headers = {
  appName: "video-fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const profile = (
  id = "primary",
  type: LlmProfile["type"] = "openai",
  modelId = "sora-2"
): LlmProfile => ({
  id,
  name: id,
  type,
  baseUrl: origin + "/" + id,
  enabled: true,
  apiKeys: ["fixture-" + id],
  models: [
    { id: modelId, name: modelId, capabilities: { videoGeneration: true } },
  ],
});
const save = async (profiles: LlmProfile[]) =>
  runtime.configuration!.save(
    profiles,
    (await runtime.configuration!.load()).revision
  );
const client = () =>
  createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: unknown): Promise<T> => {
      const r = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!r.ok) throw Object.assign(Error(r.error!.message), r.error);
      return r.result as T;
    },
  });
const waitFor = async (predicate: () => boolean) => {
  for (let n = 0; n < 300; n++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("fixture condition timed out");
};
beforeEach(async () => {
  seen.length = 0;
  polls.clear();
  mode = "success";
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-video-tasks-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/general.json"),
    JSON.stringify({ llmProxy: { mode: "none" } })
  );
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, "http://fixture");
    const endpoint = url.pathname;
    seen.push({
      path: endpoint,
      method: req.method!,
      body: raw ? JSON.parse(raw) : undefined,
      authorization: req.headers.authorization,
      key: req.headers["x-goog-api-key"] as string,
    });
    res.setHeader("content-type", "application/json");
    const id = endpoint.split("/")[1];
    if (req.method === "POST") {
      if (mode === "reject-create" && id === "primary") {
        res.statusCode = 503;
        res.end(
          JSON.stringify({ error: { message: "temporarily unavailable" } })
        );
        return;
      }
      res.end(
        JSON.stringify(
          id === "gemini"
            ? { name: "operations/job-gemini" }
            : {
                id: "job-" + id,
                status: id === "router" ? "pending" : "queued",
                progress: 0,
              }
        )
      );
      return;
    }
    if (endpoint.endsWith("/content")) {
      if (mode === "hold-content") return;
      res.setHeader("content-type", "video/mp4");
      res.end(binary);
      return;
    }
    if (mode === "hold-poll") return;
    if (mode === "fail-poll") {
      res.statusCode = 503;
      res.end(
        JSON.stringify({ error: { message: "poll temporarily unavailable" } })
      );
      return;
    }
    const count = (polls.get(id) ?? 0) + 1;
    polls.set(id, count);
    const done = count >= 2 && mode !== "hold-job";
    if (id === "gemini") {
      res.end(
        JSON.stringify({
          name: "operations/job-gemini",
          done,
          ...(done
            ? {
                response: {
                  generateVideoResponse: {
                    generatedSamples: [
                      { video: { uri: "https://fixture.invalid/gemini.mp4" } },
                    ],
                  },
                },
              }
            : {}),
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        id: "job-" + id,
        status: done
          ? "completed"
          : id === "router"
            ? "in_progress"
            : "running",
        progress: done ? 100 : 25,
        ...(done && id === "router"
          ? { unsigned_urls: ["https://fixture.invalid/router.mp4"] }
          : {}),
        ...(done && (id === "ark" || id === "agnes")
          ? { content: { video_url: "https://fixture.invalid/" + id + ".mp4" } }
          : {}),
      })
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: (scope) =>
      createNodeLlmTransport({
        getProxy: () => scope.proxy,
        resolveProxy: async () => "DIRECT",
      }),
  });
});
afterEach(async () => {
  await runtime.shutdown();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith("aiohub-video-tasks-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});
// Wire contracts and progress remain observable while Worker owns creation, polling and bytes.
it.each([
  ["primary", "openai", "sora-2"],
  ["router", "openrouter", "bytedance/seedance-2.0"],
  ["ark", "openai", "doubao-seedance-1"],
  ["agnes", "openai", "agnes-video-2.5-flash"],
  ["gemini", "gemini", "veo-3"],
] as const)(
  "executes %s video create, poll and result through the background task",
  async (id, type, modelId) => {
    await save([profile(id, type, modelId)]);
    const progress: MediaProgressUpdate[] = [];
    const response = await client().sendRequest({
      profileId: id,
      modelId,
      prompt: "waves",
      pollIntervalMs: 0,
      timeout: 3000,
      inputAttachments: [
        {
          type: "image",
          b64: "data:image/png;base64,cmVm",
          role: "first_frame",
        },
      ],
      aspectRatio: "16:9",
      durationSeconds: 5,
      resolution: "720p",
      onMediaProgress: (p) => progress.push(p),
    } as any);
    expect(progress[0]).toMatchObject({
      status: "generating",
      providerTaskId:
        id === "gemini" ? "operations/job-gemini" : "job-" + id,
    });
    expect(progress.at(-1)?.status).toBe("finishing");
    expect(response.channelExecution).toMatchObject({
      operation: "video",
      actual: { profileId: id, modelId },
      attempts: [{ status: "success" }],
    });
    if (id === "primary") {
      expect(Buffer.from(response.videos![0].b64_json as ArrayBuffer)).toEqual(
        binary
      );
      expect(seen.map((s) => s.path)).toEqual([
        "/primary/v1/videos",
        "/primary/v1/videos/job-primary",
        "/primary/v1/videos/job-primary",
        "/primary/v1/videos/job-primary/content",
      ]);
      expect(
        seen.every((s) => s.authorization === "Bearer fixture-primary")
      ).toBe(true);
    } else
      expect(response.videos![0].url).toBe(
        "https://fixture.invalid/" + id + ".mp4"
      );
    const body = seen[0].body;
    if (id === "gemini") {
      expect(seen[0].key).toBe("fixture-gemini");
      expect(body).toMatchObject({
        instances: [{ prompt: "waves" }],
        parameters: { aspectRatio: "16:9", durationSeconds: 5 },
      });
    }
    if (id === "router")
      expect(body.frame_images[0]).toMatchObject({ frame_type: "first_frame" });
    if (id === "ark") {
      expect(body.content[0].text).toContain("--duration 5");
      expect(body.content[1]).toMatchObject({
        type: "image_url",
        image_url: { url: "data:image/png;base64,cmVm" },
      });
    }
    if (id === "agnes")
      expect(body).toMatchObject({
        mode: "reference",
        images: ["data:image/png;base64,cmVm"],
        seconds: "5",
      });
  }
);
const logical = (): LlmProfile => ({
  id: "logical",
  name: "logical",
  type: "virtual",
  enabled: true,
  baseUrl: "",
  apiKeys: [],
  virtualChannel: {
    mode: "failover",
    members: ["primary", "backup"],
    maxAttempts: 2,
    totalTimeoutMs: 3000,
  },
  models: [
    {
      id: "logical-video",
      name: "video",
      capabilities: { videoGeneration: true },
      virtualBindings: {
        video: [
          { profileId: "primary", modelId: "sora-2" },
          { profileId: "backup", modelId: "sora-2" },
        ],
      },
    },
  ],
});
it.each(["reject-create", "fail-poll"] as const)(
  "%s respects the accepted video job's channel boundary",
  async (scenario) => {
    mode = scenario;
    await save([profile(), profile("backup"), logical()]);
    const pending = client().sendRequest({
      profileId: "logical",
      modelId: "logical-video",
      prompt: "waves",
      pollIntervalMs: 0,
      timeout: 3000,
    } as any);
    if (scenario === "reject-create") {
      const response = await pending;
      expect(response.channelExecution).toMatchObject({
        actual: { profileId: "backup" },
        attempts: [{ status: "error" }, { status: "success" }],
      });
      expect(
        seen.filter((s) => s.method === "POST").map((s) => s.path)
      ).toEqual(["/primary/v1/videos", "/backup/v1/videos"]);
    } else {
      await expect(pending).rejects.toMatchObject({
        channelExecution: {
          attempts: [
            { decision: { action: "stop", reason: "output_started" } },
          ],
        },
      });
      expect(seen.filter((s) => s.method === "POST")).toHaveLength(1);
      expect(seen.some((s) => s.path.startsWith("/backup/"))).toBe(false);
    }
  }
);
it.each(["delay", "poll", "content"] as const)(
  "cancels accepted video during %s without starting another job",
  async (phase) => {
    mode =
      phase === "poll"
        ? "hold-poll"
        : phase === "content"
          ? "hold-content"
          : "hold-job";
    await save([profile()]);
    const controller = new AbortController();
    const progress: MediaProgressUpdate[] = [];
    const outcome = client()
      .sendRequest({
        profileId: "primary",
        modelId: "sora-2",
        prompt: "waves",
        timeout: 3000,
        pollIntervalMs: phase === "delay" ? 5000 : 0,
        signal: controller.signal,
        onMediaProgress: (p) => progress.push(p),
      } as any)
      .catch((error) => error);
    await waitFor(() =>
      phase === "delay"
        ? progress.length > 0
        : seen.some((s) =>
            phase === "content"
              ? s.path.endsWith("/content")
              : s.method === "GET"
          )
    );
    controller.abort();
    expect(await outcome).toMatchObject({
      name: "AbortError",
      code: "TASK_CANCELLED",
    });
    expect(seen.filter((s) => s.method === "POST")).toHaveLength(1);
  }
);
it("applies one background deadline to a queued video, including poll waits", async () => {
  mode = "hold-job";
  await save([profile()]);
  await expect(
    client().sendRequest({
      profileId: "primary",
      modelId: "sora-2",
      prompt: "waves",
      timeout: 100,
      pollIntervalMs: 5000,
    } as any)
  ).rejects.toMatchObject({ code: "TASK_TIMEOUT" });
  expect(seen.map((s) => s.method)).toEqual(["POST"]);
});
