import { isNativeArchiveControl } from "../src/shared/runtime/native-database-archive";
import { COOKIE_REPOSITORY_METHODS } from "../src/shared/web-distillery/cookie-profiles";
import { BrowserCaptureError } from "../src/background-runtime/host/browser";
import { SUB_AGENT_METHODS } from "../src/shared/runtime/sub-agents";
import { EXTERNAL_AGENT_METHODS } from "../src/shared/runtime/external-agents";
// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import { TRANSCRIPTION_METHODS } from "../src/shared/transcription/runtime";
import { TOOL_HISTORY_METHOD } from "../src/shared/runtime/tool-history";
import { PLUGIN_MANAGEMENT_METHODS } from "../src/shared/runtime/plugins";
import { STARTUP_METHODS } from "../src/shared/runtime/startup";
import { VCP_EMOTICON_METHODS } from "../src/shared/vcp/emoticons";
import { VCP_RUNTIME_METHODS } from "../src/shared/vcp/runtime";
import { VCP_TOOL_METHODS } from "../src/shared/vcp/tools";
import { FILE_TRANSFER_METHODS } from "../src/shared/file-operator/transfers";
import { FILE_OPERATOR_SETTINGS_METHODS } from "../src/shared/file-operator/settings";
import { CHAT_TOPIC_METHOD } from "../src/shared/runtime/chat-topic";
import { CHAT_GENERATION_METHODS } from "../src/shared/runtime/chat-generation";
import {
  CHAT_SEARCH_METHODS,
  type ChatSearchEvent,
} from "../src/shared/runtime/chat-search";
import { callLogMethods } from "../src/shared/runtime/call-logs";
import { CHAT_INPUT_METHODS } from "../src/shared/runtime/chat-input";
import { WORLDBOOK_METHODS } from "../src/shared/runtime/worldbooks";
import { RECALL_WORKSPACE_METHODS } from "../src/shared/runtime/recall-workspace";
import { CHAT_SETTINGS_METHODS } from "../src/shared/runtime/chat-settings";
import { CHAT_PIPELINE_SETTINGS_METHODS } from "../src/shared/runtime/chat-pipeline-settings";
import { CHAT_COMPRESSION_METHODS } from "../src/shared/runtime/chat-compression";
import { CHAT_ATTACHMENT_TEXT_METHODS } from "../src/shared/runtime/chat-attachment-text";
import { CHAT_TOKEN_METHODS } from "../src/shared/runtime/chat-tokens";
import { CHAT_CONTEXT_METHODS, type ChatContextProgress } from "../src/shared/runtime/chat-context";
import { QUICK_ACTION_METHODS } from "../src/shared/runtime/quick-actions";
import { USER_PROFILE_REPOSITORY_METHODS } from "../src/shared/runtime/user-profiles";
import { SESSION_REPOSITORY_METHODS } from "../src/shared/runtime/sessions";
import { AGENT_REPOSITORY_METHODS } from "../src/shared/runtime/agents";

import { REPOSITORY_ARCHIVE_METHODS } from "../src/shared/runtime/repository-archive";
import { TOOL_RUNTIME_METHODS } from "../src/shared/runtime/tools";
import type {
  HostServiceHandler,
  HostServiceRequest,
  HostServiceResponse,
} from "./background-host-protocol";
import type { UtilityWorker as NativeWorker } from "./utility-worker";
import { terminateProcessTree } from "./process-runner";
import {
  BACKGROUND_RUNTIME_VERSION,
  type BackgroundWorkerMessage,
} from "./background-runtime-protocol";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  BACKGROUND_RUNTIME_MAX_FRAME_BYTES,
  type BackgroundJsRuntimeStatus,
} from "../src/background-runtime/protocol";

import {
  PRIVATE_HOST_METHODS,
  type PrivateHostMethod,
} from "../src/background-runtime/host/private-methods";
import { ASSET_EVENTS } from "../src/background-runtime/assets/types";

const completionLeaves = new Set([
  "context.assets.inspect",
  "context.assets.trash",
  "context.recall.backup",
  "context.browser.capture",
  "context.browser.cancel",
  "context.knowledge.archive",
  "context.recall.archive",
]);

interface Host {
  onBrowserOwnerClosed?(): Promise<void>;
  onKnowledgeOwnerClosed?(): void;
  onRecallOwnerClosed?(): void;
  onBackupOwnerClosed?(): Promise<void>;
  onRecallBackupProgress?(payload: unknown): void;
  onAssetEvent?(event: string, payload: unknown): void;
  spawnWorker(): NativeWorker;
  onUserProfilesChanged?(): void;
  onAgentsChanged?(): void;
  onChatGenerationsChanged?(ids: string[]): void;
  onChatContextProgress?(event: ChatContextProgress): void;
  onChatSearchEvent?(event: ChatSearchEvent): void;
  onPipelineSettingsChanged?(): void;
  onChatSettingsChanged?(): void;
  onQuickActionsChanged?(): void;
  onRecallWorkspaceChanged?(): void;
  onCanvasFilesChanged?(): void;
  onVisualPreviewChanged?(): void;
  onCanvasRuntimeChanged?(): void;
  onDistillerySettingsChanged?(): void;
  onTranscriptionSettingsChanged?(): void;
  onAssetSettingsChanged?(): void;
  onSessionImportsChanged?(): void;
  onSubAgentNavigationChanged?(): void;
  onDistilleryRecipesChanged?(): void;
  onDistilleryCookiesChanged?(): void;
  onWorldbooksChanged?(): void;
  onSkillSettingsChanged?(): void;
  onVcpSettingsChanged?(): void;
  onVcpRuntimeChanged?(): void;
  onVcpEmoticonsChanged?(): void;
  onToolSettingsChanged?(): void;
  onStartupChanged?(): void;
  onPluginsChanged?(): void;
  onKeyState?(
    snapshot: import("../src/llm-apis/configuration/keyProtocol").KeyStateSnapshot
  ): void;
  services?: HostServiceHandler;
  readyTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  terminateTree?(pid: number): Promise<void>;
}
interface Instance {
  worker: NativeWorker;
  generation: number;
  lastServiceId: number;
  backupUsed: boolean;
  initialized: boolean;
  initializationStarted: boolean;
  ready: boolean;
  exited: boolean;
  lastHeartbeat: number;
  lastHeartbeatAt?: number;
  connected: Promise<void>;
  resolveReady(): void;
  rejectReady(error: Error): void;
  exit: Promise<void>;
  resolveExit(): void;
  monitor?: ReturnType<typeof setInterval>;
  bootTimer?: ReturnType<typeof setTimeout>;
  stopping?: Promise<void>;
}
interface Pending {
  instance: Instance;
  owner: number;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
  hostControl?: boolean;
}
const failure = (code: string, message: string) =>
  Object.assign(Error(message), { code });

/** Application-owned runtime. Documents own RPC waiters, never the worker's lifetime. */
export class BackgroundRuntime {
  private instance?: Instance;
  private generation = 0;
  private nextId = 0;
  private closing = false;
  private shutdownPromise?: Promise<void>;
  private restarting?: Promise<BackgroundJsRuntimeStatus>;
  private recovery?: Promise<void>;
  private readonly owners = new Map<number, object>();
  private readonly hostOperations = new Set<Promise<void>>();
  private archiveControls = 0;
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly host: Host) {}

  get hasPendingOperations() {
    return !!this.instance || !!this.recovery || this.hostOperations.size > 0;
  }
  getStatus(): BackgroundJsRuntimeStatus {
    const instance = this.instance;
    return {
      available: !this.closing,
      ready:
        !!instance?.ready &&
        !instance.stopping &&
        !instance.exited &&
        performance.now() - instance.lastHeartbeat <=
          (this.host.heartbeatTimeoutMs ?? 20_000),
      generation: this.generation,
      runtimeVersion: instance?.ready ? BACKGROUND_RUNTIME_VERSION : undefined,
      lastHeartbeatAt: instance?.lastHeartbeatAt,
    };
  }
  private create(): Instance {
    const worker = this.host.spawnWorker();
    let resolveReady!: () => void,
      rejectReady!: (error: Error) => void,
      resolveExit!: () => void;
    const instance: Instance = {
      worker,
      generation: ++this.generation,
      lastServiceId: 0,
      backupUsed: false,
      initialized: false,
      initializationStarted: false,
      ready: false,
      exited: false,
      lastHeartbeat: performance.now(),
      connected: new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      }),
      resolveReady: () => resolveReady(),
      rejectReady: (error) => rejectReady(error),
      exit: new Promise<void>((resolve) => {
        resolveExit = resolve;
      }),
      resolveExit: () => resolveExit(),
    };
    // Startup may be interrupted by application shutdown before a caller awaits it.
    void instance.connected.catch(() => {});
    this.instance = instance;
    const fail = (error: Error) => {
      this.rejectInstance(instance, error);
      void this.stop(instance).catch((error) =>
        console.error("后台运行时清理失败", error)
      );
    };
    worker.on("message", (message: BackgroundWorkerMessage) => {
      if (
        instance.exited ||
        (instance.stopping &&
          message?.type !== "asset-event" &&
          message?.type !== "recall-backup-progress" &&
          !(
            message?.type === "host-request" &&
            completionLeaves.has(message.method)
          ))
      )
        return;
      if (message?.type === "host-request") {
        this.serve(instance, message);
      } else if (message?.type === "ready" && !instance.ready) {
        if (this.host.services && !instance.initialized) {
          fail(
            failure("RUNTIME_HOST_NOT_INITIALIZED", "后台宿主服务尚未初始化")
          );
          return;
        }
        if (message.runtimeVersion !== BACKGROUND_RUNTIME_VERSION) {
          fail(
            failure(
              "RUNTIME_VERSION_MISMATCH",
              "后台运行时版本不匹配，请重新启动应用"
            )
          );
          return;
        }
        instance.ready = true;
        instance.lastHeartbeat = performance.now();
        instance.lastHeartbeatAt = Date.now();
        clearTimeout(instance.bootTimer);
        instance.resolveReady();
        instance.monitor = setInterval(
          () => {
            if (
              performance.now() - instance.lastHeartbeat >
              (this.host.heartbeatTimeoutMs ?? 20_000)
            )
              fail(
                failure(
                  "RUNTIME_HEARTBEAT_TIMEOUT",
                  "后台运行时响应超时，请重试"
                )
              );
          },
          Math.min(5_000, this.host.heartbeatTimeoutMs ?? 20_000)
        );
      } else if (message?.type === "heartbeat" && instance.ready) {
        instance.lastHeartbeat = performance.now();
        instance.lastHeartbeatAt = Date.now();
      } else if (
        message?.type === "key-state" &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          this.host.onKeyState?.(message.snapshot);
        } catch {
          /* A detached view cannot invalidate a committed key transaction. */
        }
      } else if (
        message?.type === "chat-generations-changed" &&
        instance.ready &&
        !instance.stopping
      ) {
        this.host.onChatGenerationsChanged?.(message.ids);
      } else if (
        (message?.type === "chat-search-event" || message?.type === "chat-context-progress") &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          if (message.type === "chat-context-progress")
            this.host.onChatContextProgress?.(message.event);
          else this.host.onChatSearchEvent?.(message.event);
        } catch {
          /* The final RPC reply remains available. */
        }
      } else if (
        message?.type === "agents-changed" &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          this.host.onAgentsChanged?.();
        } catch {
          /* A view cannot reject a committed Agent. */
        }
      } else if (
        message?.type === "user-profiles-changed" &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          this.host.onUserProfilesChanged?.();
        } catch {
          /* An observer cannot reject an accepted edit. */
        }
      } else if (
        (message?.type === "skill-settings-changed" ||
          message?.type === "vcp-settings-changed" ||
          message?.type === "vcp-runtime-changed" ||
          message?.type === "vcp-emoticons-changed" ||
          message?.type === "tool-settings-changed" ||
          message?.type === "startup-changed" ||
          message?.type === "plugins-changed") &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          if (message.type === "plugins-changed")
            this.host.onPluginsChanged?.();
          else if (message.type === "startup-changed")
            this.host.onStartupChanged?.();
          else if (message.type === "tool-settings-changed")
            this.host.onToolSettingsChanged?.();
          else if (message.type === "vcp-emoticons-changed")
            this.host.onVcpEmoticonsChanged?.();
          else if (message.type === "vcp-runtime-changed")
            this.host.onVcpRuntimeChanged?.();
          else if (message.type === "vcp-settings-changed")
            this.host.onVcpSettingsChanged?.();
          else this.host.onSkillSettingsChanged?.();
        } catch {
          /* Observer only. */
        }
      } else if (
        (message?.type === "chat-pipeline-settings-changed" ||
          message?.type === "recall-workspace-changed" ||
          message?.type === "canvas-files-changed" ||
          message?.type === "visual-preview-changed" ||
          message?.type === "canvas-runtime-changed" ||
          message?.type === "transcription-settings-changed" ||
          message?.type === "asset-settings-changed" ||
          message?.type === "session-imports-changed" ||
          message?.type === "sub-agent-navigation-changed" ||
          message?.type === "distillery-settings-changed" ||
          message?.type === "distillery-recipes-changed" ||
          message?.type === "distillery-cookies-changed" ||
          message?.type === "quick-actions-changed" ||
          message?.type === "chat-settings-changed" ||
          message?.type === "worldbooks-changed") &&
        instance.ready &&
        !instance.stopping
      ) {
        try {
          if (message.type === "distillery-cookies-changed")
            this.host.onDistilleryCookiesChanged?.();
          else if (message.type === "distillery-recipes-changed")
            this.host.onDistilleryRecipesChanged?.();
          else if (message.type === "session-imports-changed")
            this.host.onSessionImportsChanged?.();
          else if (message.type === "sub-agent-navigation-changed")
            this.host.onSubAgentNavigationChanged?.();
          else if (message.type === "asset-settings-changed")
            this.host.onAssetSettingsChanged?.();
          else if (message.type === "transcription-settings-changed")
            this.host.onTranscriptionSettingsChanged?.();
          else if (message.type === "distillery-settings-changed")
            this.host.onDistillerySettingsChanged?.();
          else if (message.type === "canvas-runtime-changed")
            this.host.onCanvasRuntimeChanged?.();
          else if (message.type === "canvas-files-changed")
            this.host.onCanvasFilesChanged?.();
          else if (message.type === "visual-preview-changed")
            this.host.onVisualPreviewChanged?.();
          else if (message.type === "recall-workspace-changed")
            this.host.onRecallWorkspaceChanged?.();
          else if (message.type === "worldbooks-changed")
            this.host.onWorldbooksChanged?.();
          else if (message.type === "quick-actions-changed")
            this.host.onQuickActionsChanged?.();
          else if (message.type === "chat-settings-changed")
            this.host.onChatSettingsChanged?.();
          else this.host.onPipelineSettingsChanged?.();
        } catch {
          /* Observer errors do not invalidate a committed setting. */
        }
      } else if (
        message?.type === "asset-event" &&
        (instance.ready || instance.stopping) &&
        ASSET_EVENTS.includes(message.event as (typeof ASSET_EVENTS)[number])
      ) {
        try {
          this.host.onAssetEvent?.(message.event, message.payload);
        } catch {
          /* Observers do not own committed assets. */
        }
      } else if (
        message?.type === "recall-backup-progress" &&
        (instance.ready || instance.stopping)
      ) {
        try {
          this.host.onRecallBackupProgress?.(message.payload);
        } catch {
          /* Observer only. */
        }
      } else if (message?.type === "response") {
        const response = message.response;
        const pending = this.pending.get(response.id);
        if (!pending || pending.instance !== instance) return;
        this.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION)
          pending.reject(
            failure(
              "PROTOCOL_VERSION_MISMATCH",
              "后台通信版本不匹配，请重启应用"
            )
          );
        else if (response.ok) pending.resolve(response.result);
        else
          pending.reject(
            Object.assign(
              failure(
                response.error?.code ?? "RUNTIME_CALL_FAILED",
                response.error?.message ?? "后台运行时请求失败"
              ),
              { retryable: response.error?.retryable ?? false }
            )
          );
      }
    });
    worker.once("exit", () => {
      instance.exited = true;
      this.rejectInstance(
        instance,
        failure("RUNTIME_EXITED", "后台运行时已退出，请重试")
      );
      // Finish old-generation native work before discarding its package sessions
      // or admitting a replacement Worker. No package payload survives this barrier.
      const operations = [...this.hostOperations];
      if (
        instance.backupUsed ||
        this.host.onBrowserOwnerClosed ||
        this.host.onKnowledgeOwnerClosed ||
        this.host.onRecallOwnerClosed
      ) {
        const recovery = (this.recovery ?? Promise.resolve()).then(async () => {
          await this.host.onBrowserOwnerClosed?.();
          await Promise.allSettled(operations);
          this.host.onKnowledgeOwnerClosed?.();
          if (instance.backupUsed) await this.host.onBackupOwnerClosed?.();
          this.host.onRecallOwnerClosed?.();
        });
        this.recovery = recovery;
        void recovery.then(
          () => {
            if (this.recovery === recovery) this.recovery = undefined;
          },
          () => {}
        );
      }
      instance.resolveExit();
      if (this.instance === instance) this.instance = undefined;
    });
    worker.on("error", (error: unknown) =>
      fail(failure("RUNTIME_FAILED", "后台运行时出错: " + String(error)))
    );
    instance.bootTimer = setTimeout(
      () =>
        fail(failure("RUNTIME_READY_TIMEOUT", "后台运行时启动超时，请重试")),
      this.host.readyTimeoutMs ?? 15_000
    );
    return instance;
  }
  private serve(instance: Instance, request: HostServiceRequest) {
    if (
      this.instance !== instance ||
      instance.exited ||
      ((this.closing || instance.stopping) &&
        !completionLeaves.has(request.method))
    )
      return;
    // Monotonic IDs bound replay bookkeeping without retaining completed payloads/keys.
    if (
      !Number.isSafeInteger(request.id) ||
      request.id <= instance.lastServiceId
    )
      return;
    instance.lastServiceId = request.id;
    const reply = (response: HostServiceResponse) => {
      if (
        this.instance !== instance ||
        instance.exited ||
        ((instance.stopping || this.closing) &&
          request.method !== "context.assets.manage" &&
          !completionLeaves.has(request.method))
      )
        return;
      try {
        instance.worker.postMessage(response);
      } catch {
        /* The transaction already completed. */
      }
    };
    const reject = (code: string, message: string) =>
      reply({
        type: "host-response",
        id: request.id,
        ok: false,
        error: { code, message },
      });
    if (
      !this.host.services ||
      ![
        "context.browser.capture",
        "context.browser.cancel",
        "host.initialize",
        "llm.configuration.load",
        "llm.proxy.resolve",
        "context.skills.builtinRoot",
        "context.files.policy",
        "context.files.directories",
        "context.files.recycle",
        "context.assets.manage",
        "context.assets.inspect",
        "context.assets.trash",
        "context.assets.root",
        "context.assets.importGenerated",
        "context.assets.publishTranscription",
        "context.assets.get",
        "context.recall.run",
        "context.recall.backup",
        "context.knowledge.listLibraries",
        "context.knowledge.run",
        "context.knowledge.archive",
        "context.recall.archive",
        "llm.keys.execute",
      ].includes(request.method)
    ) {
      reject("HOST_METHOD_UNAVAILABLE", "后台宿主服务未实现");
      return;
    }
    if (
      !instance.ready &&
      request.method !== "host.initialize" &&
      !(instance.stopping && completionLeaves.has(request.method))
    ) {
      reject("HOST_NOT_READY", "后台运行时尚未就绪");
      return;
    }
    if (
      request.method === "host.initialize" &&
      instance.initializationStarted
    ) {
      reject("HOST_ALREADY_INITIALIZED", "后台宿主服务已初始化");
      return;
    }
    const archiveControl = isNativeArchiveControl(
      request.method,
      request.params
    );
    if (
      archiveControl
        ? this.archiveControls >= 2
        : this.hostOperations.size >= 32 &&
          request.method !== "context.browser.cancel"
    ) {
      reject("HOST_BUSY", "后台宿主请求较多，请稍后重试");
      return;
    }
    if (request.method === "host.initialize")
      instance.initializationStarted = true;
    if (request.method === "context.recall.backup") instance.backupUsed = true;
    if (archiveControl) this.archiveControls++;
    const operation = (async () => {
      try {
        const result = await this.host.services!(request);
        if (request.method === "host.initialize") instance.initialized = true;
        reply({ type: "host-response", id: request.id, ok: true, result });
      } catch (error) {
        // Owner errors can contain credential-bearing data or paths. Keep them off the wire.
        if (request.method === "context.recall.backup")
          reject(
            "NATIVE_BACKUP_FAILED",
            "备份包或数据库操作失败，请检查备份文件及思绪集状态"
          );
        else if (request.method.startsWith("context.browser.")) {
          const safe =
            error instanceof BrowserCaptureError
              ? error
              : new BrowserCaptureError("BROWSER_FAILED");
          reject(safe.code, safe.message);
        } else reject("HOST_SERVICE_FAILED", "后台宿主服务调用失败");
      }
    })();
    this.hostOperations.add(operation);
    void operation.finally(() => {
      this.hostOperations.delete(operation);
      if (archiveControl) this.archiveControls--;
    });
  }
  private rejectInstance(instance: Instance, error: Error) {
    instance.ready = false;
    clearTimeout(instance.bootTimer);
    clearInterval(instance.monitor);
    instance.rejectReady(error);
    for (const [id, pending] of this.pending) {
      if (pending.instance !== instance) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }
  private stop(instance: Instance, reason?: "restart" | "exit"): Promise<void> {
    if (instance.stopping) return instance.stopping;
    const requestShutdown = reason && instance.ready;
    instance.stopping = (async () => {
      this.rejectInstance(
        instance,
        failure("RUNTIME_STOPPED", "后台运行时已停止")
      );
      if (instance.exited) return;
      const wait = async (gracefulWait = false) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            instance.exit.then(() => true),
            new Promise<false>((resolve) => {
              timer = setTimeout(
                () => resolve(false),
                this.host.shutdownTimeoutMs ?? (gracefulWait ? 10_000 : 2_000)
              );
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      if (requestShutdown) {
        try {
          instance.worker.postMessage(
            reason === "restart"
              ? { type: "shutdown", reason }
              : { type: "shutdown" }
          );
          if (await wait(true)) return;
        } catch {
          /* Fall through to process termination. */
        }
      }
      instance.worker.kill();
      if (await wait()) return;
      if (instance.worker.pid)
        await (this.host.terminateTree ?? terminateProcessTree)(
          instance.worker.pid
        );
      if (!(await wait()))
        throw failure("RUNTIME_SHUTDOWN_TIMEOUT", "后台运行时进程清理超时");
    })();
    return instance.stopping;
  }
  private async waitRecovery(): Promise<void> {
    try {
      await this.recovery;
    } catch {
      throw failure(
        "RUNTIME_RECOVERY_FAILED",
        "后台备份会话清理失败，请重启应用"
      );
    }
  }
  private async ensure(duringRestart = false): Promise<Instance> {
    if (!duringRestart && this.restarting) await this.restarting;
    if (this.recovery) await this.waitRecovery();
    if (this.closing) throw failure("RUNTIME_STOPPED", "应用正在退出");
    if (
      this.instance?.ready &&
      performance.now() - this.instance.lastHeartbeat >
        (this.host.heartbeatTimeoutMs ?? 20_000)
    )
      await this.stop(this.instance);
    if (this.instance?.stopping) await this.instance.stopping;
    if (this.recovery) await this.waitRecovery();
    if (this.closing) throw failure("RUNTIME_STOPPED", "应用正在退出");
    const instance = this.instance ?? this.create();
    await instance.connected;
    if (!instance.ready || instance.stopping || instance.exited)
      throw failure("RUNTIME_EXITED", "后台运行时已退出，请重试");
    return instance;
  }
  restart(): Promise<BackgroundJsRuntimeStatus> {
    if (this.closing)
      return Promise.reject(failure("RUNTIME_STOPPED", "应用正在退出"));
    if (this.restarting) return this.restarting;
    const task = (async () => {
      if (this.instance) await this.stop(this.instance, "restart");
      await this.ensure(true);
      return this.getStatus();
    })().finally(() => {
      if (this.restarting === task) this.restarting = undefined;
    });
    this.restarting = task;
    return task;
  }
  async start(): Promise<BackgroundJsRuntimeStatus> {
    await this.ensure();
    return this.getStatus();
  }
  async call(
    owner: number,
    method: unknown,
    payload: unknown,
    timeoutMs: unknown = 30_000,
    protocolVersion: unknown = BACKGROUND_RUNTIME_PROTOCOL_VERSION
  ): Promise<unknown> {
    if (
      typeof method !== "string" ||
      !method.length ||
      method.length > 200 ||
      typeof timeoutMs !== "number" ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 120_000
    )
      throw failure("INVALID_ARGUMENT", "后台运行时请求参数无效");
    if (
      ![
        ...TOOL_RUNTIME_METHODS,
        ...REPOSITORY_ARCHIVE_METHODS,
        ...STARTUP_METHODS,
        ...PLUGIN_MANAGEMENT_METHODS,
        ...FILE_OPERATOR_SETTINGS_METHODS,
        ...FILE_TRANSFER_METHODS,
        ...VCP_TOOL_METHODS,
        ...VCP_RUNTIME_METHODS,
        ...VCP_EMOTICON_METHODS,
        "vcpSettings.read",
        "vcpSettings.save",
        "vcpAdminPanel.open",
        ...TRANSCRIPTION_METHODS,
        "assetDescriptionSettings.read",
        "assetDescriptionSettings.save",
        "assetSettings.read",
        "assetSettings.save",
        "assetSettings.readView",
        "assetSettings.saveView",
        "approvalSettings.read",
        "approvalSettings.save",
        "ocr.listTesseractLanguages",
        "transcriptionSettings.read",
        "transcriptionSettings.save",
        "distillerySettings.read",
        "distillerySettings.save",
        "distilleryRecipes.list",
        "distilleryRecipes.get",
        "distilleryRecipes.match",
        "distilleryRecipes.mutate",
        ...COOKIE_REPOSITORY_METHODS,
        ...AGENT_REPOSITORY_METHODS,
        ...USER_PROFILE_REPOSITORY_METHODS,
        ...QUICK_ACTION_METHODS,
        ...SESSION_REPOSITORY_METHODS,
        ...CHAT_CONTEXT_METHODS,
        ...CHAT_PIPELINE_SETTINGS_METHODS,
        ...CHAT_SETTINGS_METHODS,
        ...RECALL_WORKSPACE_METHODS,
        ...WORLDBOOK_METHODS,
        TOOL_HISTORY_METHOD,
        ...CHAT_TOKEN_METHODS,
        ...CHAT_ATTACHMENT_TEXT_METHODS,
        ...CHAT_COMPRESSION_METHODS,
        ...CHAT_INPUT_METHODS,
        ...CHAT_SEARCH_METHODS,
        CHAT_TOPIC_METHOD,
        ...CHAT_GENERATION_METHODS,
        ...SUB_AGENT_METHODS,
        ...EXTERNAL_AGENT_METHODS,
        "runtime.ping",
        "runtime.getInfo",
        "channels.resolveCandidates",
        ...callLogMethods,
        "inspector.internal.read",
        "inspector.internal.configure",
        "inspector.internal.clear",
        "inspector.internal.delete",
        "channels.getTaskInfo",
        "channels.submit",
        "channels.read",
        "channels.readDiagnostics",
        "channels.readOutput",
        "channels.prepareInput",
        "channels.writeInput",
        "channels.releaseInput",
        "channels.cancel",
        "channels.release",
        "channels.list",
        "configuration.load",
        "configuration.save",
        "configuration.prepareProbe",
        "configuration.releaseProbe",
        "keys.call",
        "network.prepare",
        "network.write",
        "network.start",
        "network.poll",
        "network.cancel",
      ].includes(method)
    )
      throw failure("METHOD_NOT_IMPLEMENTED", "后台运行时方法未实现");
    return this.dispatch(owner, method, payload, timeoutMs, protocolVersion);
  }
  /** Main-only capability: renderer calls cannot select this transport or its owner. */
  callPrivate(method: PrivateHostMethod, payload: unknown): Promise<unknown> {
    if (!PRIVATE_HOST_METHODS.includes(method))
      throw failure("METHOD_NOT_ALLOWED", "后台宿主方法无效");
    return this.dispatch(
      -1,
      method,
      payload,
      undefined,
      BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      true
    );
  }
  private async dispatch(
    owner: number,
    method: string,
    payload: unknown,
    timeoutMs: number | undefined,
    protocolVersion: unknown,
    hostOwned = false
  ): Promise<unknown> {
    if (protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION)
      throw Object.assign(
        failure("PROTOCOL_VERSION_MISMATCH", "后台通信版本不匹配，请重启应用"),
        { retryable: false }
      );
    if (
      Buffer.byteLength(
        JSON.stringify({
          protocolVersion,
          id: "0".repeat(40),
          method,
          payload,
          timeoutMs,
          ...(hostOwned ? { hostOwned: true } : {}),
        }),
        "utf8"
      ) > BACKGROUND_RUNTIME_MAX_FRAME_BYTES
    )
      throw failure(
        "FRAME_TOO_LARGE",
        "会话数据超出单次传输上限，请先导出并拆分大型会话"
      );
    const token = this.owners.get(owner) ?? {};
    this.owners.set(owner, token);
    const instance = await this.ensure();
    if (this.owners.get(owner) !== token)
      throw failure("DOCUMENT_CLOSED", "请求页面已关闭");
    // Backup commands retain independent wait slots while catalog readers wait
    // behind their directory queue, so owner-bound cancellation stays available.
    const hostControl = hostOwned && method !== "assets.hostRun";
    if (
      hostControl
        ? [...this.pending.values()].filter((value) => value.hostControl)
            .length >= 8
        : [...this.pending.values()].filter((value) => !value.hostControl)
            .length >= 64
    )
      throw failure("RUNTIME_BUSY", "后台运行时请求较多，请稍后重试");
    const id = `${instance.generation}:${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.pending.delete(id);
              reject(
                failure("RUNTIME_CALL_TIMEOUT", `后台运行时请求超时: ${method}`)
              );
            }, timeoutMs);
      this.pending.set(id, {
        instance,
        owner,
        resolve,
        reject,
        timer,
        hostControl,
      });
      try {
        instance.worker.postMessage({
          type: "request",
          request: {
            protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
            id,
            method,
            payload,
            ...(hostOwned ? { hostOwned: true } : {}),
          },
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  disposeOwner(owner: number) {
    this.owners.delete(owner);
    for (const [id, pending] of this.pending) {
      if (pending.owner !== owner) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(failure("DOCUMENT_CLOSED", "请求页面已关闭"));
    }
  }
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closing = true;
    this.owners.clear();
    this.shutdownPromise = (async () => {
      try {
        if (this.instance) await this.stop(this.instance, "exit");
      } finally {
        try {
          await this.recovery;
        } finally {
          // Shutdown can request native leaves for work already accepted in Bun.
          while (this.hostOperations.size)
            await Promise.allSettled(this.hostOperations);
        }
      }
    })();
    return this.shutdownPromise;
  }
}
