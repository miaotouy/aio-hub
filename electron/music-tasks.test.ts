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
import type {
  MediaGenerationOptions,
  MediaProgressUpdate,
} from "../src/llm-apis/types";
type Options = MediaGenerationOptions & { pollIntervalMs?: number };
let root: string,
  origin: string,
  server: Server,
  runtime: BackgroundRuntimeServices;
let mode:
  | "success"
  | "reject-create"
  | "fail-poll"
  | "fail-after-lyrics"
  | "hold-poll"
  | "hold-request";
const binary = Buffer.alloc(300_001, 177),
  seen: Array<{
    path: string;
    method: string;
    body: any;
    authorization?: string;
    custom?: string;
  }> = [];
const polls = new Map<string, number>();
const headers = {
  appName: "music-fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const profile = (
  id = "primary",
  type: LlmProfile["type"] = "suno-newapi",
  modelId = type === "suno-newapi" ? "chirp-v4" : "music-2.6"
): LlmProfile => ({
  id,
  name: id,
  type,
  baseUrl: origin + "/" + id,
  enabled: true,
  apiKeys: ["fixture-" + id],
  customHeaders: { "X-Fixture": "{{appName}}" },
  models: [
    { id: modelId, name: modelId, capabilities: { musicGeneration: true } },
  ],
});
const save = async (profiles: LlmProfile[]) =>
  runtime.configuration!.save(
    profiles,
    (await runtime.configuration!.load()).revision
  );
const client = (track?: (method: string, payload: any) => void) =>
  createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: unknown): Promise<T> => {
      track?.(method, payload);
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
  mode = "success";
  seen.length = 0;
  polls.clear();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-music-tasks-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/general.json"),
    JSON.stringify({ llmProxy: { mode: "none" } })
  );
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const raw = Buffer.concat(chunks).toString(),
      body = raw ? JSON.parse(raw) : undefined,
      endpoint = new URL(req.url!, "http://fixture").pathname,
      id = endpoint.split("/")[1];
    seen.push({
      path: endpoint,
      method: req.method!,
      body,
      authorization: req.headers.authorization,
      custom: req.headers["x-fixture"] as string,
    });
    res.setHeader("content-type", "application/json");
    if (mode === "hold-request" && req.method === "POST") return;
    if (
      (mode === "reject-create" && id === "primary" && req.method === "POST") ||
      (mode === "fail-after-lyrics" && endpoint.endsWith("/music_generation"))
    ) {
      res.statusCode = 503;
      res.end(
        JSON.stringify({ error: { message: "temporarily unavailable" } })
      );
      return;
    }
    if (endpoint.endsWith("/lyrics_generation")) {
      res.end(
        JSON.stringify({
          song_title: "fixture title",
          style_tags: "soft pop",
          lyrics: "[Verse]\nfixture lyrics",
          base_resp: { status_code: 0 },
        })
      );
      return;
    }
    if (endpoint.endsWith("/music_cover_preprocess")) {
      res.end(
        JSON.stringify({
          cover_feature_id: "feature-123",
          formatted_lyrics: "[Verse]\nsource",
          structure_result: '{"segments":[]}',
          audio_duration: 12,
          trace_id: "trace-1",
          base_resp: { status_code: 0 },
        })
      );
      return;
    }
    if (endpoint.endsWith("/music_generation")) {
      res.end(
        JSON.stringify({
          data: {
            audio:
              body.output_format === "url"
                ? "https://fixture.invalid/song.mp3"
                : binary.toString("hex"),
          },
          extra_info: { music_duration: 12500 },
          trace_id: "music-1",
          base_resp: { status_code: 0 },
        })
      );
      return;
    }
    if (endpoint.endsWith("/suno/submit/music")) {
      res.end(JSON.stringify({ code: "success", data: "job-" + id }));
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
    res.end(
      JSON.stringify({
        code: "success",
        data: {
          status: count >= 2 ? "SUCCESS" : "IN_PROGRESS",
          progress: count >= 2 ? "100%" : "25%",
          ...(count >= 2
            ? {
                data: [1, 2].map((n) => ({
                  id: "clip-" + n,
                  title: "song-" + n,
                  audio_url: "https://fixture.invalid/song-" + n + ".mp3",
                  video_url: "https://fixture.invalid/song-" + n + ".mp4",
                  image_url: "https://fixture.invalid/cover-" + n + ".png",
                  metadata: { duration: 12.5 },
                })),
              }
            : {}),
        },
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
    !path.basename(root).startsWith("aiohub-music-tasks-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});
// Paid music operations preserve wire inputs, all result assets and the chosen member across stages.
it.each(["simple", "custom"])(
  "runs Suno %s music with progress and every returned clip",
  async (suno_mode) => {
    await save([profile()]);
    const progress: MediaProgressUpdate[] = [];
    const result = await client().sendRequest({
      profileId: "primary",
      modelId: "chirp-v4",
      prompt: "waves",
      pollIntervalMs: 0,
      params: {
        suno_mode,
        mv: "chirp-v4",
        title: "custom title",
        tags: "pop",
        continue_clip_id: "prior",
        continue_at: 5,
      },
      onMediaProgress: (p) => progress.push(p),
    } as Options);
    expect(result.audios?.map((a) => a.url)).toEqual([
      "https://fixture.invalid/song-1.mp3",
      "https://fixture.invalid/song-2.mp3",
    ]);
    expect(result.videos).toHaveLength(2);
    expect(result.images).toHaveLength(2);
    expect(result.content).toContain("song-1");
    expect(progress[0]).toMatchObject({
      status: "generating",
      providerTaskId: "job-primary",
    });
    expect(progress.at(-1)?.status).toBe("finishing");
    expect(result.channelExecution).toMatchObject({
      operation: "music",
      actual: { profileId: "primary", modelId: "chirp-v4" },
    });
    expect(seen[0]).toMatchObject({
      path: "/primary/suno/submit/music",
      authorization: "Bearer fixture-primary",
      custom: "music-fixture",
    });
    expect(seen[0].body).toMatchObject(
      suno_mode === "simple"
        ? { gpt_description_prompt: "waves", mv: "chirp-v4" }
        : {
            prompt: "waves",
            title: "custom title",
            tags: "pop",
            continue_clip_id: "prior",
            continue_at: 5,
          }
    );
  }
);
it("generates MiniMax lyrics and preserves hex audio, duration and summary in one task", async () => {
  await save([profile("primary", "minimax-music")]);
  const progress: MediaProgressUpdate[] = [];
  const result = await client().sendRequest({
    profileId: "primary",
    modelId: "music-2.6",
    prompt: "warm song",
    params: {
      lyrics_source: "generate",
      output_format: "hex",
      audio_setting: { format: "wav" },
    },
    onMediaProgress: (p) => progress.push(p),
  });
  expect(seen.map((s) => s.path)).toEqual([
    "/primary/v1/lyrics_generation",
    "/primary/v1/music_generation",
  ]);
  expect(seen[1].body).toMatchObject({
    model: "music-2.6",
    lyrics: "[Verse]\nfixture lyrics",
    audio_setting: { format: "wav" },
  });
  expect(Buffer.from(result.audios![0].b64_json as string, "base64")).toEqual(
    binary
  );
  expect(result.audios![0]).toMatchObject({ duration: 12.5, format: "wav" });
  expect(result.revisedPrompt).toBe("[Verse]\nfixture lyrics");
  expect(result.content).toContain("fixture title");
  expect(progress[0].status).toBe("generating");
  expect(seen.every((s) => s.authorization === "Bearer fixture-primary")).toBe(
    true
  );
});
it("keeps instrumental generation free of the lyrics stage and returns URL audio", async () => {
  await save([profile("primary", "minimax-music")]);
  const result = await client().sendRequest({
    profileId: "primary",
    modelId: "music-2.6",
    prompt: "piano",
    params: {
      minimax_music_mode: "instrumental",
      lyrics_source: "generate",
      lyrics: "ignored",
      output_format: "url",
    },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0].body).toMatchObject({ is_instrumental: true });
  expect(result.audios![0].url).toBe("https://fixture.invalid/song.mp3");
});
it("preserves feature-only MiniMax cover input", async () => {
  await save([profile("primary", "minimax-music", "music-cover")]);
  await client().sendRequest({
    profileId: "primary",
    modelId: "music-cover",
    prompt: "cover",
    params: {
      cover_reference_mode: "feature",
      cover_feature_id: "feature-123",
      lyrics: "manual",
      audio_base64: "stale",
      output_format: "url",
    },
  });
  expect(seen[0].body).toMatchObject({
    model: "music-cover",
    cover_feature_id: "feature-123",
    lyrics: "manual",
  });
  expect(seen[0].body.audio_base64).toBeUndefined();
});
it("hands a large cover-preprocess input to the owner in chunks and returns structured feature data", async () => {
  const source = profile("primary", "minimax-music", "music-cover-free");
  source.models[0].capabilities = undefined;
  await save([source]);
  let writes = 0;
  const audio = Buffer.alloc(800_000, 95).toString("base64");
  const result = await client((method, payload) => {
    if (method === "channels.writeInput") writes++;
    if (method === "channels.submit") {
      expect(payload.request.options).toEqual({
        profileId: "primary",
        modelId: "music-cover-free",
      });
      expect(payload.inputId).toBeTypeOf("string");
    }
  }).sendRequest({
    profileId: "primary",
    modelId: "music-cover-free",
    musicAction: "cover-preprocess",
    params: { audio_base64: "data:audio/wav;base64," + audio },
  });
  expect(writes).toBeGreaterThan(1);
  expect(seen[0].body).toEqual({
    model: "music-cover-free",
    audio_base64: audio,
  });
  expect(result.musicCoverPreprocess).toMatchObject({
    cover_feature_id: "feature-123",
    formatted_lyrics: "[Verse]\nsource",
    audio_duration: 12,
    trace_id: "trace-1",
  });
  expect(result.channelExecution?.operation).toBe("music");
});
const logical = (type: LlmProfile["type"] = "suno-newapi"): LlmProfile => ({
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
      id: "logical-music",
      name: "music",
      capabilities: { musicGeneration: true },
      virtualBindings: {
        music: ["primary", "backup"].map((profileId) => ({
          profileId,
          modelId: type === "suno-newapi" ? "chirp-v4" : "music-2.6",
        })),
      },
    },
  ],
});
it.each(["reject-create", "fail-poll"] as const)(
  "%s respects accepted Suno task ownership",
  async (scenario) => {
    mode = scenario;
    await save([profile(), profile("backup"), logical()]);
    const pending = client().sendRequest({
      profileId: "logical",
      modelId: "logical-music",
      prompt: "song",
      pollIntervalMs: 0,
    } as Options);
    if (scenario === "reject-create") {
      const result = await pending;
      expect(result.channelExecution).toMatchObject({
        actual: { profileId: "backup" },
        attempts: [{ status: "error" }, { status: "success" }],
      });
      expect(seen.filter((s) => s.method === "POST")).toHaveLength(2);
    } else {
      await expect(pending).rejects.toMatchObject({
        channelExecution: {
          attempts: [
            { decision: { action: "stop", reason: "output_started" } },
          ],
        },
      });
      expect(seen.filter((s) => s.method === "POST")).toHaveLength(1);
    }
  }
);
it("pins MiniMax to its member after paid lyrics generation even when synthesis fails", async () => {
  mode = "fail-after-lyrics";
  await save([
    profile("primary", "minimax-music"),
    profile("backup", "minimax-music"),
    logical("minimax-music"),
  ]);
  await expect(
    client().sendRequest({
      profileId: "logical",
      modelId: "logical-music",
      prompt: "song",
      params: { lyrics_source: "generate", output_format: "url" },
    })
  ).rejects.toMatchObject({
    channelExecution: {
      attempts: [{ decision: { reason: "output_started", action: "stop" } }],
    },
  });
  expect(seen.map((s) => s.path)).toEqual([
    "/primary/v1/lyrics_generation",
    "/primary/v1/music_generation",
  ]);
});
it("rejects conflicting cover sources and incompatible provider actions before any upstream call", async () => {
  await save([profile(), profile("minimax", "minimax-music", "music-cover")]);
  await expect(
    client().sendRequest({
      profileId: "minimax",
      modelId: "music-cover",
      musicAction: "cover-preprocess",
      params: {
        audio_url: "https://fixture.invalid/source",
        audio_base64: "cmVm",
      },
    })
  ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(
    client().sendRequest({
      profileId: "primary",
      modelId: "chirp-v4",
      musicAction: "cover-preprocess",
      params: { audio_url: "https://fixture.invalid/source" },
    })
  ).rejects.toMatchObject({ code: "CHANNEL_REQUEST_FAILED" });
  expect(seen).toHaveLength(0);
});
it.each(["suno", "preprocess"] as const)(
  "cancels %s execution while the worker owns its wait",
  async (phase) => {
    mode = phase === "suno" ? "hold-poll" : "hold-request";
    const type = phase === "suno" ? "suno-newapi" : "minimax-music",
      modelId = phase === "suno" ? "chirp-v4" : "music-cover";
    await save([profile("primary", type, modelId)]);
    const controller = new AbortController();
    const outcome = client()
      .sendRequest({
        profileId: "primary",
        modelId,
        signal: controller.signal,
        pollIntervalMs: 0,
        ...(phase === "preprocess"
          ? {
              musicAction: "cover-preprocess",
              params: { audio_url: "https://fixture.invalid/source.mp3" },
            }
          : { prompt: "song" }),
      } as Options)
      .catch((e) => e);
    await waitFor(() =>
      seen.some((s) =>
        phase === "suno"
          ? s.method === "GET"
          : s.path.endsWith("/music_cover_preprocess")
      )
    );
    controller.abort();
    expect(await outcome).toMatchObject({
      name: "AbortError",
      code: "TASK_CANCELLED",
    });
  }
);
it("applies the task deadline during music polling", async () => {
  mode = "hold-poll";
  await save([profile()]);
  await expect(
    client().sendRequest({
      profileId: "primary",
      modelId: "chirp-v4",
      prompt: "song",
      pollIntervalMs: 0,
      timeout: 300,
    } as Options)
  ).rejects.toMatchObject({ code: "TASK_TIMEOUT" });
});
