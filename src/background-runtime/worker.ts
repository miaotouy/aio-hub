import { configureFileMetadataRuntime } from "../backend/file-operator/metadata";
import { createBrowserCapturePort } from "./host/browser";
import { nativeRecallBackupRequest } from "./host/recall-backup";
import {
  contextKnowledgeRequest,
  type ContextKnowledgePort,
  type ContextKnowledgeRequest,
} from "./host/context-knowledge";
import { ContextFilePolicyReader } from "./host/context-file-policy";
import {
  contextRecallRequest,
  type ContextRecallPort,
} from "./host/context-recall";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  BackgroundModelHostCapabilities,
  BackgroundContextHostCapabilities,
} from "./host/capabilities";
import { BackgroundHostClient } from "./host/client";
import { createNodeLlmTransport } from "./host/network/node-transport";
import { BackgroundRuntimeServices } from "./services";
import {
  BACKGROUND_RUNTIME_VERSION,
  BACKGROUND_HEARTBEAT_INTERVAL_MS,
} from "./runtime-version";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  BACKGROUND_RUNTIME_MAX_FRAME_BYTES,
  type BackgroundJsRuntimeRequest,
} from "./protocol";

const knowledgeArchive: NonNullable<
  BackgroundContextHostCapabilities["knowledgeArchive"]
> = (request) =>
  host.call("context.knowledge.archive", request, undefined, {
    waitForCompletion: true,
  });
const recallArchive: NonNullable<
  BackgroundContextHostCapabilities["recallArchive"]
> = (request) =>
  host.call("context.recall.archive", request, undefined, {
    waitForCompletion: true,
  });
const MAX_FRAME_BYTES = BACKGROUND_RUNTIME_MAX_FRAME_BYTES;
const write = (message: unknown) =>
  process.stdout.write(JSON.stringify(message) + "\n");
const electronHost = process.env.AIO_BACKGROUND_HOST === "electron";
const host = new BackgroundHostClient(write);
const callRecall: ContextRecallPort = async <T>(
  command: string,
  args?: Record<string, unknown>,
  signal?: AbortSignal
) =>
  (await host.call(
    "context.recall.run",
    contextRecallRequest({ command, args: args ?? {} }),
    signal,
    { waitForCompletion: true }
  )) as T;

const callKnowledge: ContextKnowledgePort = async <T>(
  request: ContextKnowledgeRequest,
  signal?: AbortSignal
) =>
  (await host.call(
    "context.knowledge.run",
    contextKnowledgeRequest(request),
    signal,
    { waitForCompletion: true }
  )) as T;
const hostEnvironment = (environment: {
  assetStorageEnabled?: unknown;
  appVersion?: unknown;
  appMode?: unknown;
}): Pick<
  BackgroundContextHostCapabilities,
  "ownedAssets" | "recallBackup" | "appVersion" | "appMode"
> => ({
  appVersion:
    typeof environment.appVersion === "string"
      ? environment.appVersion
      : undefined,
  appMode:
    environment.appMode === "development" || environment.appMode === "release"
      ? environment.appMode
      : undefined,
  recallBackup:
    environment.assetStorageEnabled &&
    typeof environment.appVersion === "string"
      ? {
          appVersion: environment.appVersion,
          emit: (payload) => write({ type: "recall-backup-progress", payload }),
          port: {
            run: (command, args) =>
              host.call(
                "context.recall.backup",
                nativeRecallBackupRequest({ command, args }),
                undefined,
                { waitForCompletion: true }
              ),
          },
        }
      : undefined,
  ownedAssets: environment.assetStorageEnabled
    ? {
        emit: (event, payload) =>
          write({ type: "asset-event", event, payload }),
        trashItem: async (filename) => {
          await host.call(
            "context.assets.trash",
            { path: filename },
            undefined,
            { waitForCompletion: true }
          );
        },
        inspectMedia: async (filename, assetType, generateThumbnail) => {
          const value = await host.call(
            "context.assets.inspect",
            { path: filename, assetType, generateThumbnail },
            undefined,
            { waitForCompletion: true }
          );
          return {
            metadata: value.metadata,
            ...(value.thumbnailBase64
              ? {
                  thumbnail: Buffer.from(value.thumbnailBase64, "base64"),
                }
              : {}),
          };
        },
      }
    : undefined,
});
const runtimeInfo = {
  runtimeVersion: BACKGROUND_RUNTIME_VERSION,
  protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  engine: "bun",
  bunVersion:
    (globalThis as typeof globalThis & { Bun?: { version: string } }).Bun
      ?.version ?? "unknown",
  pid: process.pid,
  startedAt: new Date().toISOString(),
};
let services: BackgroundRuntimeServices | undefined;
let closing = false;
const changedRuns = new Set<string>();
let hintTimer: ReturnType<typeof setTimeout> | undefined;
function generationChanged(id: string) {
  if (closing) return;
  changedRuns.add(id);
  hintTimer ??= setTimeout(() => {
    hintTimer = undefined;
    write({ type: "chat-generations-changed", ids: [...changedRuns] });
    changedRuns.clear();
  }, 24);
}
let stopping: Promise<void> | undefined;
const initialize = (
  root?: string,
  network?: BackgroundModelHostCapabilities,
  context?: BackgroundContextHostCapabilities
) => {
  if (services || closing) throw new Error("后台能力已初始化或正在关闭");
  if (context?.runtimeRoot) configureFileMetadataRuntime(context.runtimeRoot);
  services = new BackgroundRuntimeServices(
    root,
    (snapshot) => write({ type: "key-state", snapshot }),
    network,
    context,
    () => write({ type: "user-profiles-changed" }),
    () => write({ type: "chat-pipeline-settings-changed" }),
    () => write({ type: "skill-settings-changed" }),
    () => write({ type: "vcp-settings-changed" }),
    () => write({ type: "vcp-runtime-changed" }),
    () => write({ type: "vcp-emoticons-changed" }),
    () => write({ type: "tool-settings-changed" }),
    () => write({ type: "startup-changed" }),
    () => write({ type: "plugins-changed" }),
    () => write({ type: "chat-settings-changed" }),
    () => write({ type: "worldbooks-changed" }),
    () => write({ type: "recall-workspace-changed" }),
    () => write({ type: "canvas-files-changed" }),
    () => write({ type: "canvas-runtime-changed" }),
    () => write({ type: "distillery-settings-changed" }),
    () => write({ type: "distillery-recipes-changed" }),
    () => write({ type: "distillery-cookies-changed" }),
    () => write({ type: "quick-actions-changed" }),
    () => write({ type: "transcription-settings-changed" }),
    () => write({ type: "asset-settings-changed" }),
    () => write({ type: "agents-changed" }),
    (event) => write({ type: "chat-search-event", event }),
    () => write({ type: "session-imports-changed" })
  );
  if (services.chatContexts)
    services.chatContexts.onProgress = (event) =>
      write({ type: "chat-context-progress", event });
  services.backend?.sessions.generations.onChanged(generationChanged);
  services.backend?.sessions.subAgents.onNavigationChanged(() => {
    if (!closing) write({ type: "sub-agent-navigation-changed" });
  });
  write({ type: "ready", runtimeVersion: BACKGROUND_RUNTIME_VERSION });
  write({ type: "canvas-runtime-changed" });
  write({ type: "agents-changed" });
};
const heartbeat = setInterval(
  () => write({ type: "heartbeat", at: Date.now() }),
  BACKGROUND_HEARTBEAT_INTERVAL_MS
);
function shutdown(code = 0, reason?: "restart"): Promise<void> {
  if (stopping) return stopping;
  closing = true;
  clearInterval(heartbeat);
  clearTimeout(hintTimer);
  changedRuns.clear();
  stopping = (async () => {
    try {
      await services?.shutdown(reason);
    } catch {
      code = 1;
    }
    host.close();
    process.exitCode = code;
    process.stdin.destroy();
  })();
  return stopping;
}
function protocolError(code = "INVALID_REQUEST") {
  write({
    type: "protocol-error",
    error: { code, retryable: false, message: "后台请求格式无效" },
  });
}
function receive(message: unknown) {
  if (!message || typeof message !== "object")
    throw new TypeError("Invalid worker frame");
  const frame = message as Record<string, unknown>;
  if (frame.type === "shutdown") {
    void shutdown(0, frame.reason === "restart" ? "restart" : undefined);
    return;
  }
  if (frame.type === "host-response") {
    if (
      !host ||
      !Number.isSafeInteger(frame.id) ||
      typeof frame.ok !== "boolean" ||
      (!frame.ok &&
        (!frame.error ||
          typeof frame.error !== "object" ||
          typeof (frame.error as Record<string, unknown>).code !== "string" ||
          typeof (frame.error as Record<string, unknown>).message !== "string"))
    )
      throw new TypeError("Invalid host reply");
    host.receive(frame as Parameters<BackgroundHostClient["receive"]>[0]);
    return;
  }
  if (frame.type === "host-initialize") {
    if (
      electronHost ||
      process.env.AIO_BACKGROUND_INITIALIZE !== "1" ||
      frame.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION
    )
      throw new Error("后台初始化协议无效");
    const root = process.env.AIO_BACKGROUND_DATA_DIR;
    const runtimeRoot = process.env.AIO_BACKGROUND_RUNTIME_ROOT;
    if (
      ![root, runtimeRoot].every(
        (value) =>
          typeof value === "string" &&
          path.isAbsolute(value) &&
          !value.includes("\0")
      )
    )
      throw new Error("后台宿主环境无效");
    initialize(
      root,
      {
        resolveProxy: (url) => host.call("llm.proxy.resolve", { url }),
        createTransport: (scope) =>
          createNodeLlmTransport({
            getProxy: () => scope.proxy,
            resolveProxy: (url) =>
              host.call("llm.proxy.resolve", { url }, scope.signal),
          }),
      },
      {
        // Tauri resource_dir can use \\?\ paths on Windows; Bun require cannot resolve them.
        runtimeRoot: fileURLToPath(pathToFileURL(runtimeRoot!)),
        browserCapture:
          frame.browserCaptureEnabled === true
            ? createBrowserCapturePort(host)
            : undefined,
        agentPresetRoot:
          typeof frame.agentPresetRoot === "string"
            ? frame.agentPresetRoot
            : undefined,
        canvasTemplateRoot:
          typeof frame.canvasTemplateRoot === "string"
            ? frame.canvasTemplateRoot
            : undefined,
        pluginDevelopmentRoot:
          typeof frame.pluginDevelopmentRoot === "string"
            ? frame.pluginDevelopmentRoot
            : undefined,
        ...hostEnvironment(frame),
        manageAssets: (request) =>
          host.call("context.assets.manage", request, undefined, {
            waitForCompletion: true,
          }),
        getBuiltinSkillRoot: () =>
          host.call("context.skills.builtinRoot", undefined),
        recall: callRecall,
        knowledge: callKnowledge,
        knowledgeArchive:
          frame.knowledgeArchiveEnabled === true ? knowledgeArchive : undefined,
        recallArchive:
          frame.recallArchiveEnabled === true ? recallArchive : undefined,
        listKnowledgeLibraries: (signal) =>
          host.call("context.knowledge.listLibraries", undefined, signal, {
            waitForCompletion: true,
          }),
        getAssetRoot: (signal) =>
          host.call("context.assets.root", undefined, signal, {
            waitForCompletion: true,
          }),
        importGeneratedAsset: (request) =>
          host.call("context.assets.importGenerated", request),
        publishTranscriptionResult: (request) =>
          host.call("context.assets.publishTranscription", request),
        getAssetById: (id, signal) =>
          host.call("context.assets.get", { id }, signal, {
            waitForCompletion: true,
          }),
        recycleFile: (request, signal) =>
          host.call("context.files.recycle", request, signal),
        getDefaultFileDirectories: (signal) =>
          host.call("context.files.directories", undefined, signal, {
            waitForCompletion: true,
          }),
        getLocalSecurity: (signal) =>
          new ContextFilePolicyReader(root!, () =>
            host.call("context.files.directories", undefined, signal, {
              waitForCompletion: true,
            })
          ).load(),
      }
    );
    return;
  }
  if (closing) return;
  const request = message as BackgroundJsRuntimeRequest;
  if (typeof request.id !== "string" || typeof request.method !== "string")
    throw new TypeError("Invalid worker request");
  if (!services) throw new Error("后台宿主能力尚未初始化");
  void services
    .dispatch(request, runtimeInfo)
    .then((response) => write({ type: "response", response }));
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  input += chunk;
  let newline = input.indexOf("\n");
  while (newline >= 0) {
    const frame = input.slice(0, newline);
    input = input.slice(newline + 1);
    if (Buffer.byteLength(frame, "utf8") > MAX_FRAME_BYTES) {
      protocolError("FRAME_TOO_LARGE");
      void shutdown(1);
      return;
    }
    if (frame) {
      try {
        receive(JSON.parse(frame));
      } catch {
        protocolError();
      }
    }
    newline = input.indexOf("\n");
  }
  if (Buffer.byteLength(input, "utf8") > MAX_FRAME_BYTES) {
    protocolError("FRAME_TOO_LARGE");
    void shutdown(1);
  }
});
process.stdin.on("end", () => {
  // Completion replies cannot arrive after the input pipe has closed.
  host.close();
  void shutdown();
});
process.once("exit", () => host?.close());
if (electronHost) {
  void host
    .call("host.initialize", undefined)
    .then((environment) => {
      if (closing) return;
      if (
        !environment ||
        ![environment.root, environment.runtimeRoot].every(
          (value) =>
            typeof value === "string" &&
            path.isAbsolute(value) &&
            !value.includes("\0")
        )
      )
        throw new Error("后台宿主环境无效");
      const log = (message: string) =>
        console.warn("[background-model]", message);
      initialize(
        environment.root,
        {
          resolveProxy: (url) => host.call("llm.proxy.resolve", { url }),
          diagnostics: {
            logger: { debug: log, info: log, warn: log },
            errors: {
              error: (_error, message) => log(message),
              warn: (_error, message) => log(message),
            },
          },
          createTransport: (scope) =>
            createNodeLlmTransport({
              getProxy: () => scope.proxy,
              resolveProxy: (url) =>
                host.call("llm.proxy.resolve", { url }, scope.signal),
            }),
        },
        {
          runtimeRoot: environment.runtimeRoot,
          browserCapture:
            environment.browserCaptureEnabled === true
              ? createBrowserCapturePort(host)
              : undefined,
          agentPresetRoot: environment.agentPresetRoot,
          canvasTemplateRoot: environment.canvasTemplateRoot,
          pluginDevelopmentRoot: environment.pluginDevelopmentRoot,
          ...hostEnvironment(environment),
          manageAssets: (request) =>
            host.call("context.assets.manage", request, undefined, {
              waitForCompletion: true,
            }),
          getBuiltinSkillRoot: () =>
            host.call("context.skills.builtinRoot", undefined),
          recall: callRecall,
          knowledge: callKnowledge,
          recallArchive:
            environment.recallArchiveEnabled === true
              ? recallArchive
              : undefined,
          knowledgeArchive:
            environment.knowledgeArchiveEnabled === true
              ? knowledgeArchive
              : undefined,
          listKnowledgeLibraries: (signal) =>
            host.call("context.knowledge.listLibraries", undefined, signal, {
              waitForCompletion: true,
            }),
          importGeneratedAsset: (request) =>
            host.call("context.assets.importGenerated", request),
          publishTranscriptionResult: (request) =>
            host.call("context.assets.publishTranscription", request),
          getAssetById: (id, signal) =>
            host.call("context.assets.get", { id }, signal, {
              waitForCompletion: true,
            }),
          getAssetRoot: (signal) =>
            host.call("context.assets.root", undefined, signal, {
              waitForCompletion: true,
            }),
          recycleFile: (request, signal) =>
            host.call("context.files.recycle", request, signal),
          getDefaultFileDirectories: (signal) =>
            host.call("context.files.directories", undefined, signal, {
              waitForCompletion: true,
            }),
          getLocalSecurity: (signal) =>
            host.call("context.files.policy", undefined, signal, {
              waitForCompletion: true,
            }),
        }
      );
    })
    .catch(() => {
      void shutdown(1);
    });
} else if (process.env.AIO_BACKGROUND_INITIALIZE !== "1")
  initialize(process.env.AIO_BACKGROUND_DATA_DIR);
