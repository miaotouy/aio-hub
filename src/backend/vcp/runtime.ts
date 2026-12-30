// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { version } from "../../../package.json";
import { VcpNodeProtocol } from "../../shared/vcp/node-protocol";
import { canonicalVcpBridgeId } from "../../shared/vcp/agent-contribution";
import { VCP_MESSAGE_TYPES, type VcpMessage } from "../../shared/vcp/messages";
import type { VcpConfig } from "../../shared/vcp/settings";
import type {
  VcpEndpoint,
  VcpRegistration,
  VcpRuntimeSnapshot,
} from "../../shared/vcp/runtime";
import type { VcpToolCommand } from "../../shared/vcp/tools";
import type { VcpLocalMediaBinding } from "../../types/local-media";
import type { AgentFileSecurity } from "../../background-runtime/host/file-security";
import { resolveVcpToolMediaPath } from "./local-tool-media";
import type { ImportVcpToolAsset } from "./tool-media";
import type {
  VcpCallbackCaller,
  VcpImageResultProjection,
  VerifiedVcpCallback,
} from "./tools";
import { isMediaDelivery, isAssetInspection } from "../../shared/runtime/media-generation";
import { requiresVcpAgentContext } from "./tools";
import type {
  VcpNodeMetadata,
  VcpToolApprovalRequest,
} from "../../shared/vcp/distributed";
import { chatMediaReceipt } from "../media-generation/task-status";
import { createBackendToolsClient, createToolTaskWaiter } from "../../shared/runtime/tool-client";
import { createVcpToolClient } from "../../shared/vcp/tool-client";
import { createFileTransferClient } from "../../shared/file-operator/transfer-client";
import { transferSourceLabel } from "../../shared/file-operator/transfers";
import { createVcpManifests } from "./manifests";
import { VcpSettingsRepository } from "./settings";
import { VcpHistory } from "./history";
import { VcpBridge } from "./bridge";
import { createModuleLogger } from "../logging";
import type { BackendToolRegistry } from "../tools/registry";
import type { BackendToolRuntime } from "../tools/runtime";
import {
  ToolRuntimeError,
  assertArguments,
  type ToolService,
} from "../tools/types";
/** Only verified callbacks observe early receipts. Keep the durable task running. */
export function createVcpCallbackClient(
  tools: BackendToolRuntime, submit: NonNullable<VcpRuntimePorts["submitCallback"]>,
  verified: VerifiedVcpCallback
) {
  return createVcpToolClient(
    { call: (_method, payload) => submit(payload, verified) },
    {
      waitForTask: createToolTaskWaiter({
        read: async (id, cursor) => {
          const read = await tools.read(id, cursor);
          return { ...read, snapshot: chatMediaReceipt(read.snapshot) };
        },
        resolveApproval: (input) => tools.resolveApproval(input),
        wait: (task, cursor, signal) => tools.waitForChange(task.id, cursor, signal),
      }),
      cancel: (id) => tools.cancel(id),
    }
  );
}
const logger = createModuleLogger("backend/vcp");
const endpoints: VcpEndpoint[] = ["observer", "log", "distributed"];
type Socket = WebSocket & { terminate?(): void };
interface Slot {
  nodeId?: string;
  socket: Socket;
  epoch: number;
  callbackBase: string;
  callbackNodeId?: string;
  live: boolean;
  protocol: VcpNodeProtocol;
  closed: Promise<void>;
  hasClosed: boolean;
  timer?: ReturnType<typeof setInterval>;
  pendingPing?: number;
}
export interface VcpRuntimePorts {
  appVersion?: string;
  appMode?: VcpNodeMetadata["appMode"];
  settings: VcpSettingsRepository;
  loadFilePolicy(): Promise<AgentFileSecurity>;
  importToolAsset?: ImportVcpToolAsset;
  registry: BackendToolRegistry;
  tools: BackendToolRuntime;
  call(method: string, payload: unknown): Promise<any>;
  submitCallback?(
    command: VcpToolCommand,
    callback: VerifiedVcpCallback
  ): ReturnType<BackendToolRuntime["submitDistributed"]>;
  changed?(): void;
  socket?(url: string): WebSocket;
  retryMs?: number;
  heartbeatMs?: number;
  autoConnect?(): Promise<boolean>;
}
export function vcpEndpointUrl(
  config: Pick<VcpConfig, "wsUrl" | "vcpKey">,
  endpoint: VcpEndpoint
): string {
  const url = new URL(config.wsUrl);
  if (
    !["ws:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw Error("invalid endpoint");
  let base = url.pathname
    .replace(
      /\/(?:vcpinfo|VCPlog|vcp-distributed-server)(?:\/VCP_Key=.*)?\/?$/i,
      ""
    )
    .replace(/\/$/, "");
  const path = {
    observer: "vcpinfo",
    log: "VCPlog",
    distributed: "vcp-distributed-server",
  }[endpoint];
  url.pathname =
    base + "/" + path + "/VCP_Key=" + encodeURIComponent(config.vcpKey);
  return url.toString();
}
/** All physical sockets, timers, protocol work and history belong to the Bun process. */
export class VcpRuntime {
  private state: Omit<
    VcpRuntimeSnapshot,
    "sequence" | "messages" | "historyError"
  > = {
    generation: randomUUID(),
    revision: 0,
    desired: false,
    connection: { status: "disconnected", reconnectAttempts: 0 },
    endpoints: {
      observer: "disconnected",
      log: "disconnected",
      distributed: "disconnected",
    },
    error: "",
    distributed: {
      nodeId: null,
      status: "disconnected",
      lastHeartbeat: null,
      exposedTools: [],
      pendingExposedTools: [],
      bridgeManifests: [],
      bridgeRevision: 0,
      bridgeStatus: "idle",
    },
  };
  readonly history: VcpHistory;
  readonly bridge: VcpBridge;
  private sockets = new Map<VcpEndpoint, Slot>();
  // Retain only the negotiated peer URL across a socket gap, never a retired grant.
  private callbackPeer?: string;
  private agentCallbacks = new Map<
    string,
    {
      slot: Slot;
      caller: VcpCallbackCaller;
      signal: AbortSignal;
      projectImageResult?: VcpImageResultProjection;
    }
  >();
  private retired = new Set<Slot>();
  private retries = new Map<VcpEndpoint, ReturnType<typeof setTimeout>>();
  private startupRetry?: ReturnType<typeof setTimeout>;
  private attempts = new Map<VcpEndpoint, number>();
  private work = new Set<Promise<unknown>>();
  private lifecycle: Promise<unknown> = Promise.resolve();
  private closing = false;
  private epoch = 0;
  private intent = 0;
  private config?: VcpConfig;
  private eventTimer?: ReturnType<typeof setTimeout>;
  private registerTimer?: ReturnType<typeof setTimeout>;
  private acknowledgeTimer?: ReturnType<typeof setTimeout>;
  private catalog = "";
  private initial?: Promise<void>;
  private archive = new RepositoryOwnerScope(
    () =>
      this.state.desired ||
      this.sockets.size > 0 ||
      this.retired.size > 0 ||
      this.retries.size > 0 ||
      this.startupRetry !== undefined ||
      this.work.size > 0,
    "REPOSITORY_VCP_ACTIVE",
    "请先断开 VCP 连接并等待请求清理完成，再导入配置"
  );
  async withRepositoryRestore<T>(action: () => Promise<T>) {
    await this.start();
    return this.archive.restore(action);
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.history.archiveScope(async () => {
      try {
        return await action();
      } finally {
        if (restoring) {
          this.config = undefined;
          this.callbackPeer = undefined;
          this.state.generation = randomUUID();
          this.state.error = "";
          this.changed();
        }
      }
    }, restoring);
  }
  constructor(
    root: string,
    private ports: VcpRuntimePorts
  ) {
    this.history = new VcpHistory(root, () => this.changed());
    this.bridge = new VcpBridge(
      ports.registry,
      async () => (await ports.settings.read("distributed")).config,
      (data) => this.send("distributed", data),
      () =>
        this.sockets.get("distributed")?.live === true &&
        this.state.endpoints.distributed === "connected",
      () => this.changed(),
      () => this.config,
      { loadPolicy: ports.loadFilePolicy, importAsset: ports.importToolAsset }
    );
  }
  async resolveToolMediaPath(location: {
    path: string;
    vcpLocal: VcpLocalMediaBinding;
  }) {
    const { config } = await this.ports.settings.read("connection");
    return resolveVcpToolMediaPath(location, config, this.ports.loadFilePolicy);
  }
  readonly approvalTool: ToolService = {
    id: "vcp-connector",
    name: "VCP 连接器",
    methods: [
      {
        metadata: {
          name: "approve_server_request",
          displayName: "VCP 服务端操作确认",
          agentCallable: false,
          distributedExposed: false,
          approval: "always",
          parameters: [
            { name: "tool", type: "string" },
            { name: "server", type: "string" },
            { name: "args", type: "object" },
          ],
          returnType: "Promise<boolean>",
        },
        invoke: async (args, context) => {
          await context.requestApproval(
            {
              kind: "permission",
              title: "VCP 服务端请求执行 " + String(args.tool).slice(0, 256),
              details: {
                server: args.server,
                tool: args.tool,
                args: args.args,
              },
            },
            context.signal
          );
          return true;
        },
      },
    ],
  };
  /** A credential exists only for an in-flight chat request to this connected VCP peer. */
  bindAgentCallback(
    url: string,
    caller: VcpCallbackCaller,
    signal: AbortSignal,
    projectImageResult?: VcpImageResultProjection
  ) {
    const slot = this.sockets.get("distributed"),
      node = slot?.callbackNodeId;
    const base = slot?.callbackBase ?? this.callbackPeer;
    if (signal.aborted || !base) return;
    const request = new URL(url);
    const endpoint = request.origin + request.pathname;
    if (
      endpoint !== `${base}/v1/chat/completions` &&
      endpoint !== `${base}/v1/chatvcp/completions`
    )
      return;
    if (
      !slot?.live ||
      slot.socket.readyState !== 1 ||
      !node ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(node)
    ) {
      // During reconnect a bare chat would be routed by IP to another instance.
      if (base === this.callbackPeer)
        return { header: "local-only", dispose() {} };
      return;
    }
    const token = randomUUID();
    this.agentCallbacks.set(token, {
      slot,
      caller: structuredClone(caller),
      signal,
      projectImageResult,
    });
    const dispose = () => {
      signal.removeEventListener("abort", dispose);
      this.agentCallbacks.delete(token);
    };
    signal.addEventListener("abort", dispose, { once: true });
    return { header: `${node}.${token}`, dispose };
  }
  private resolveAgentCallback(token: string, slot: Slot): VerifiedVcpCallback {
    const lease = this.agentCallbacks.get(token);
    const assertActive = () => {
      if (
        !lease ||
        lease.slot !== slot ||
        this.agentCallbacks.get(token) !== lease ||
        this.sockets.get("distributed") !== slot ||
        !slot.live ||
        lease.signal.aborted
      )
        throw new ToolRuntimeError(
          "VCP_AGENT_CONTEXT_EXPIRED",
          "AIO 会话回调授权已失效，请从当前会话重新发起调用"
        );
    };
    assertActive();
    const current = lease!;
    return {
      ...current.caller,
      signal: current.signal,
      assertActive,
      projectImageResult:
        current.projectImageResult &&
        (async (...args) => {
          const projected = await current.projectImageResult!(...args);
          assertActive();
          current.caller.referenceMediaAssetIds = [
            ...new Set([
              ...(current.caller.referenceMediaAssetIds ?? []),
              ...projected.assetIds,
            ]),
          ];
          return projected;
        }),
    };
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    try {
      this.archive.assertAvailable();
    } catch (error) {
      return Promise.reject(error);
    }
    const task = this.lifecycle.catch(() => {}).then(fn);
    this.lifecycle = task;
    return this.track(task);
  }
  private track<T>(task: Promise<T>): Promise<T> {
    this.work.add(task);
    void task.finally(() => this.work.delete(task)).catch(() => {});
    return task;
  }
  private changed() {
    this.state.revision++;
    if (this.closing || this.eventTimer) return;
    this.eventTimer = setTimeout(() => {
      this.eventTimer = undefined;
      try {
        this.ports.changed?.();
      } catch {
        /* committed state remains readable */
      }
    }, 40);
  }
  private autoConnect() {
    return this.ports.autoConnect?.() ?? Promise.resolve(false);
  }
  start() {
    return (this.initial ??= this.track(
      (async () => {
        try {
          await this.history.initialize();
        } catch (error) {
          this.fail(error);
        }
      })()
    ));
  }
  private fail(error: unknown) {
    const message =
      error instanceof ToolRuntimeError
        ? error.message
        : "VCP 连接处理失败，请检查连接设置后重试";
    if (this.state.error === message) return;
    this.state.error = message;
    this.changed();
    logger.warn(message);
  }
  get distributedRegistration(): VcpRegistration {
    return this.state.distributed;
  }
  async read(): Promise<VcpRuntimeSnapshot> {
    await this.start();
    const before = this.history.error;
    try {
      await this.history.initialize();
      if (before && this.state.error === before) {
        this.state.error = "";
        this.changed();
      }
    } catch (error) {
      this.fail(error);
    }
    return structuredClone({
      ...this.state,
      historyError: this.history.error,
      sequence: this.history.sequence,
      messages: this.history.messages,
      distributed: {
        ...this.state.distributed,
        bridgeManifests: this.bridge.manifests.map((manifest) => {
          const value = structuredClone(manifest);
          value.name = canonicalVcpBridgeId(value.name);
          for (const field of Object.values(value.configSchema ?? {}))
            if (field.secret || field.type === "password") delete field.default;
          return value;
        }),
        bridgeRevision: this.bridge.catalogRevision,
        bridgeStatus: this.bridge.status,
      },
    });
  }
  private async connectConfigured(replaceExisting: boolean) {
    this.intent++;
    return this.serial(async () => {
      if (this.closing)
        throw new ToolRuntimeError("VCP_RUNTIME_STOPPED", "VCP 服务正在退出");
      await this.history.initialize();
      const config = (await this.ports.settings.read("connection")).config;
      if (!config.wsUrl || !config.vcpKey)
        throw new ToolRuntimeError(
          "VCP_CONNECTION_CONFIG_REQUIRED",
          "请先填写 WebSocket 地址和 VCP Key"
        );
      for (const endpoint of endpoints)
        try {
          vcpEndpointUrl(config, endpoint);
        } catch {
          throw new ToolRuntimeError(
            "VCP_CONNECTION_CONFIG_INVALID",
            "VCP 地址需要有效的 ws:// 或 wss:// 地址"
          );
        }
      this.state.desired = true;
      this.state.error = "";
      if (
        replaceExisting ||
        (this.config &&
          ["wsUrl", "vcpKey", "mode"].some(
            (k) =>
              this.config![k as keyof VcpConfig] !== config[k as keyof VcpConfig]
          ))
      )
        await this.retireAll();
      await this.drainRetired();
      this.config = config;
      const selected =
        config.mode === "observer"
          ? ["observer", "log"]
          : config.mode === "distributed"
            ? ["distributed"]
            : endpoints;
      for (const endpoint of selected as VcpEndpoint[]) {
        if (
          this.sockets.has(endpoint) &&
          this.state.endpoints[endpoint] !== "connected"
        )
          await this.retire(endpoint);
        if (!this.sockets.has(endpoint)) this.open(endpoint);
      }
      this.changed();
    });
  }
  connect() {
    return this.connectConfigured(false);
  }
  async connectAtStartup(signal: AbortSignal) {
    signal.throwIfAborted();
    const intent = this.intent + 1;
    try {
      await this.connect();
      while (true) {
        signal.throwIfAborted();
        if (this.intent !== intent || !this.state.desired)
          throw new ToolRuntimeError(
            "STARTUP_SUPERSEDED",
            "启动连接已由手动操作接管"
          );
        const selected =
          this.config!.mode === "observer"
            ? ["observer", "log"]
            : this.config!.mode === "distributed"
              ? ["distributed"]
              : endpoints;
        if (
          selected.every(
            (e) => this.state.endpoints[e as VcpEndpoint] === "connected"
          )
        )
          return;
        await new Promise<void>((done, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(signal.reason);
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            done();
          }, 25);
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
      }
    } catch (error) {
      if (this.intent === intent && signal.aborted) {
        const nextIntent = intent + 1;
        await this.disconnect();
        if (
          (signal.reason as { code?: string })?.code === "STARTUP_TIMEOUT" &&
          !this.closing &&
          this.intent === nextIntent
        )
          this.retryAfterStartup(nextIntent);
      }
      throw error;
    }
  }
  private retryAfterStartup(intent: number) {
    this.startupRetry = setTimeout(() => {
      this.startupRetry = undefined;
      void this.track(
        (async () => {
          if (this.closing || this.intent !== intent) return;
          // The startup manager records the timeout and may disable the task.
          if (!(await this.autoConnect())) return;
          if (this.closing || this.intent !== intent) return;
          await this.connect();
        })()
      ).catch((error) => this.fail(error));
    }, this.ports.retryMs ?? 1000);
  }
  async disconnect() {
    this.intent++;
    return this.serial(async () => {
      this.state.desired = false;
      await this.retireAll();
      this.changed();
    });
  }
  reconnect() {
    return this.connectConfigured(true);
  }
  settingsChanged() {
    return this.track(
      this.serial(async () => {
        if (this.closing) return;
        try {
          const next = (await this.ports.settings.read("connection")).config;
          await this.history.trim(next.maxHistory);
          if (
            this.config &&
            this.state.desired &&
            ["wsUrl", "vcpKey", "mode"].some(
              (k) =>
                this.config![k as keyof VcpConfig] !==
                next[k as keyof VcpConfig]
            )
          ) {
            this.intent++;
            await this.retireAll();
            await this.drainRetired();
            this.config = next;
            if (next.wsUrl && next.vcpKey) {
              const selected =
                next.mode === "observer"
                  ? ["observer", "log"]
                  : next.mode === "distributed"
                    ? ["distributed"]
                    : endpoints;
              for (const endpoint of selected as VcpEndpoint[])
                this.open(endpoint);
            }
          } else if (this.config) this.config = next;
          if (this.sockets.get("distributed")?.live) {
            const enabled = (await this.ports.settings.read("distributed"))
              .config.enableBridge;
            if (!enabled) await this.bridge.clear();
            else if (this.state.endpoints.distributed === "connected") {
              await this.bridge.apply();
              if (!this.bridge.manifests.length)
                void this.track(this.bridge.refresh()).catch((e) =>
                  this.fail(e)
                );
            }
            this.registerTools();
          }
          this.changed();
        } catch (error) {
          this.fail(error);
        }
      })
    );
  }
  private updateStatus() {
    const values = endpoints.map((e) => this.state.endpoints[e]);
    this.state.connection.status = values.includes("connected")
      ? "connected"
      : values.includes("connecting")
        ? "connecting"
        : values.includes("error")
          ? "error"
          : "disconnected";
    this.state.distributed.status = this.state.endpoints.distributed;
    this.changed();
  }
  private send(endpoint: VcpEndpoint, value: unknown) {
    const slot = this.sockets.get(endpoint);
    if (!slot?.live || slot.socket.readyState !== 1)
      throw new ToolRuntimeError(
        "VCP_DISCONNECTED",
        "VCP 连接已断开，请重新连接"
      );
    const content = JSON.stringify(value);
    if (Buffer.byteLength(content) > 64 * 1024 * 1024)
      throw new ToolRuntimeError(
        "VCP_RESULT_TOO_LARGE",
        "VCP 结果过大，请分批读取"
      );
    slot.socket.send(content);
  }
  private open(endpoint: VcpEndpoint) {
    const config = this.config!;
    const url = vcpEndpointUrl(config, endpoint);
    let socket: Socket;
    try {
      socket = (this.ports.socket?.(url) ?? new WebSocket(url)) as Socket;
    } catch {
      throw new ToolRuntimeError(
        "VCP_CONNECT_FAILED",
        "VCP 连接创建失败，请检查地址、密钥和网络后重试"
      );
    }
    const peer = new URL(url);
    const sourcePath = peer.pathname.split("/VCP_Key=")[0];
    peer.protocol = peer.protocol === "wss:" ? "https:" : "http:";
    const callbackBase =
      peer.origin + sourcePath.replace(/\/vcp-distributed-server$/, "");
    let closed!: () => void;
    const slot: Slot = {
      socket,
      epoch: ++this.epoch,
      callbackBase,
      live: true,
      hasClosed: false,
      closed: new Promise((resolve) => {
        closed = resolve;
      }),
      protocol: null!,
    };
    const current = () =>
      !this.closing && this.sockets.get(endpoint) === slot && slot.live;
    const serverId = transferSourceLabel(url) + sourcePath;
    const tools = createBackendToolsClient({
      call: (method, payload) => this.ports.call(method, payload),
    });
    const execute = createVcpToolClient(
      { call: (_m, payload) => this.ports.call("vcpTools.submit", payload) },
      tools
    );
    const files = createFileTransferClient(
      { call: (method, payload) => this.ports.call(method, payload) },
      tools
    );
    slot.protocol = new VcpNodeProtocol(
      (data) => {
        if (current()) this.send(endpoint, data);
      },
      serverId,
      {
        logger,
        execute: async (command, { signal, callbackToken }) => {
          logger.info("Executing distributed tool", {
            appVersion: this.ports.appVersion ?? version,
            pid: process.pid,
            nodeId: slot.nodeId,
            requestId: command.source.requestId,
            toolId: command.toolId,
            method: command.method,
          });
          const toolId = command.toolId.replace(/_/g, "-");
          if (
            !requiresVcpAgentContext(toolId, command.method) ||
            !callbackToken ||
            !this.ports.submitCallback
          )
            return execute.execute(command, { signal });
          const verified = this.resolveAgentCallback(callbackToken, slot);
          const value = await createVcpCallbackClient(
            this.ports.tools, this.ports.submitCallback, verified
          ).execute(command, {
            signal: AbortSignal.any([signal, verified.signal]),
          });
          if (
            (!isMediaDelivery(toolId, command.method) &&
              !isAssetInspection(toolId, command.method)) ||
            !verified.projectImageResult
          )
            return value;
          const callbackSignal = AbortSignal.any([signal, verified.signal]);
          return (
            await verified.projectImageResult(
              value,
              callbackSignal,
              async (path) => {
                const file = await files.read(
                  {
                    operationId: randomUUID(),
                    path,
                    source: { type: "vcp", ...command.source },
                  },
                  { signal: callbackSignal }
                );
                return Buffer.from(file.fileData, "base64").toString("utf8");
              },
              command.method
            )
          ).value;
        },
        readFile: (command, observer) => files.read(command, observer),
        approve: (data, signal) =>
          this.approve(serverId, data, signal, current),
        manifests: (id, plugins, features) => {
          void this.track(
            this.bridge.receiveManifests(id, plugins, features)
          ).catch((e) => this.fail(e));
        },
        result: (id, response) => this.bridge.receiveResult(id, response),
        status: (data) => this.bridge.receiveStatus(data as any),
      }
    );
    this.sockets.set(endpoint, slot);
    this.state.endpoints[endpoint] = "connecting";
    this.updateStatus();
    socket.onopen = () => {
      if (!current()) return;
      this.attempts.delete(endpoint);
      const retry = this.retries.get(endpoint);
      if (retry) clearTimeout(retry);
      this.retries.delete(endpoint);
      this.state.endpoints[endpoint] = "connected";
      this.state.error = "";
      this.updateStatus();
      if (endpoint === "distributed") {
        this.state.distributed.apiBase = slot.callbackBase;
        this.registerTools();
        void this.track(this.bridge.refresh()).catch((e) => {
          if (current() && (e as Error).message !== "请先启用 VCP 工具桥接")
            this.fail(e);
        });
        void this.heartbeat(slot);
        slot.timer = setInterval(() => {
          void this.heartbeat(slot);
        }, this.ports.heartbeatMs ?? 30000);
      } else if (endpoint === "observer")
        slot.timer = setInterval(() => {
          if (current() && socket.readyState === 1) {
            slot.pendingPing = Date.now();
            this.send(endpoint, { type: "ping" });
          }
        }, this.ports.heartbeatMs ?? 30000);
    };
    socket.onmessage = (event) => {
      if (!current()) return;
      try {
        if (
          typeof event.data !== "string" ||
          Buffer.byteLength(event.data) > 16 * 1024 * 1024
        )
          throw new ToolRuntimeError(
            "VCP_MESSAGE_INVALID",
            "VCP 消息格式无效或过大，请检查服务端输出"
          );
        const value = JSON.parse(event.data);
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw Error();
        if (value.type === "pong") {
          if (slot.pendingPing !== undefined) {
            this.state.connection.lastPingLatency =
              Date.now() - slot.pendingPing;
            this.state.connection.lastPingTime = Date.now();
            slot.pendingPing = undefined;
            this.changed();
          }
          return;
        }
        if ((VCP_MESSAGE_TYPES as readonly string[]).includes(value.type)) {
          const message = {
            ...value,
            timestamp:
              typeof value.timestamp === "number"
                ? value.timestamp
                : Date.now(),
          } as VcpMessage;
          void this.track(
            this.history
              .append(message, this.config!.maxHistory)
              .then(() => this.changed())
          ).catch((e) => this.fail(e));
          return;
        }
        this.frame(endpoint, slot, value);
      } catch (error) {
        this.fail(error);
      }
    };
    socket.onerror = () => {
      if (current()) {
        this.state.endpoints[endpoint] = "error";
        this.state.error = "VCP 连接失败，请确认服务端地址、密钥和网络";
        this.updateStatus();
        this.scheduleRetry(endpoint, slot);
      }
    };
    socket.onclose = () => {
      slot.hasClosed = true;
      closed();
      this.retired.delete(slot);
      if (!current()) return;
      slot.live = false;
      if (slot.timer) clearInterval(slot.timer);
      slot.protocol.abortAllInFlight();
      this.sockets.delete(endpoint);
      this.state.endpoints[endpoint] = "disconnected";
      if (endpoint === "distributed") {
        this.resetDistributed();
        void this.track(this.bridge.clear()).catch((e) => this.fail(e));
      }
      this.updateStatus();
      // A peer can close cleanly during a service restart. Locally retired slots
      // have already lost ownership above, so only live connections reach here.
      this.scheduleRetry(endpoint, slot);
    };
  }
  private frame(endpoint: VcpEndpoint, slot: Slot, value: any) {
    const data = value.data ?? value;
    if (value.type === "tool_approval_request") {
      void this.track(slot.protocol.handleToolApprovalRequest(data)).catch(
        (e) => this.fail(e)
      );
      return;
    }
    if (endpoint !== "distributed") return;
    if (
      ["connection_ack", "assign_node_id", "register_tools_ack"].includes(
        value.type
      )
    ) {
      const id =
        value.nodeId ||
        value.serverId ||
        value.clientId ||
        data.nodeId ||
        data.serverId ||
        data.clientId ||
        data.id;
      if (typeof id === "string") {
        slot.nodeId = id.slice(0, 4096);
        this.state.distributed.nodeId = slot.nodeId;
      }
      if (value.type === "connection_ack") {
        slot.callbackNodeId =
          data.capabilities?.aioAgentCallback === true &&
          typeof data.serverId === "string"
            ? data.serverId
            : undefined;
        this.callbackPeer = slot.callbackNodeId ? slot.callbackBase : undefined;
      }
      if (value.type === "register_tools_ack")
        this.finishRegistration(
          data.success === false ? "failed" : "acknowledged"
        );
      this.changed();
    } else if (value.type === "execute_tool") {
      void this.track(slot.protocol.handleExecuteTool(data)).catch((e) =>
        this.fail(e)
      );
    } else if (value.type === "cancel_tool") {
      if (typeof data.requestId === "string")
        slot.protocol.handleCancelTool(data.requestId);
    } else if (value.type === "vcp_manifest_response")
      slot.protocol.handleVcpManifestsResponse(data);
    else if (value.type === "vcp_tool_result")
      slot.protocol.handleVcpToolResult(data);
    else if (value.type === "vcp_tool_status")
      slot.protocol.handleVcpToolStatus(data);
  }
  private async approve(
    serverId: string,
    data: VcpToolApprovalRequest,
    signal: AbortSignal,
    current: () => boolean
  ) {
    if (
      !data ||
      typeof data.requestId !== "string" ||
      !data.requestId ||
      data.requestId.length > 256 ||
      typeof data.toolName !== "string" ||
      data.toolName.length > 256
    )
      throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 审批请求格式无效");
    assertArguments(data.args ?? {});
    const tools = createBackendToolsClient({
      call: (method, payload) => this.ports.call(method, payload),
    });
    const client = createVcpToolClient(
      {
        call: () =>
          this.ports.tools.submitExternalRequest(
            {
              operationId:
                "vcp-approval-" +
                createHash("sha256")
                  .update(JSON.stringify([serverId, data.requestId]))
                  .digest("hex"),
              toolId: "vcp-connector",
              method: "approve_server_request",
              args: {
                server: transferSourceLabel(serverId),
                tool: data.toolName,
                args: data.args ?? {},
              },
            },
            {
              identity: { serverId, requestId: data.requestId },
              source: {
                kind: "vcp",
                server: transferSourceLabel(serverId),
                requestId: data.requestId,
              },
              timeoutMs: 115000,
              authorize: async () => {
                if (!current())
                  throw new ToolRuntimeError(
                    "VCP_DISCONNECTED",
                    "VCP 连接已断开"
                  );
              },
            }
          ),
      },
      tools
    );
    try {
      return (
        (await client.execute(
          {
            toolId: "vcp-connector",
            method: "approve_server_request",
            args: {},
            source: { serverId, requestId: data.requestId },
          },
          { signal }
        )) === true
      );
    } catch (error) {
      if (signal.aborted) throw error;
      return false;
    }
  }
  private resetDistributed() {
    delete this.state.distributed.apiBase;
    delete this.state.distributed.registration;
    if (this.registerTimer) clearTimeout(this.registerTimer);
    if (this.acknowledgeTimer) clearTimeout(this.acknowledgeTimer);
    this.registerTimer = undefined;
    this.acknowledgeTimer = undefined;
    Object.assign(this.state.distributed, {
      nodeId: null,
      exposedTools: [],
      pendingExposedTools: [],
      lastHeartbeat: null,
    });
    this.catalog = "";
  }
  registerTools() {
    if (this.closing) return;
    // A changed selection invalidates the old list even during the debounce.
    delete this.state.distributed.registration;
    this.changed();
    if (this.registerTimer) clearTimeout(this.registerTimer);
    this.registerTimer = setTimeout(() => {
      this.registerTimer = undefined;
      void this.track(this.registerNow()).catch((e) => {
        if (this.state.distributed.status === "connected") {
          this.state.distributed.registration = "failed";
          this.changed();
        }
        this.fail(e);
      });
    }, 100);
  }
  private async registerNow() {
    const slot = this.sockets.get("distributed");
    if (!slot?.live || slot.socket.readyState !== 1) return;
    const [saved, catalog] = await Promise.all([
      this.ports.settings.read("distributed"),
      this.ports.registry.describe(),
    ]);
    if (this.sockets.get("distributed") !== slot || !slot.live) return;
    const tools = createVcpManifests(catalog, saved.config);
    this.catalog = JSON.stringify(catalog);
    slot.protocol.sendRegisterTools(saved.config.serverName, tools, {
      appVersion: this.ports.appVersion ?? version,
      appMode: this.ports.appMode,
    });
    this.state.distributed.pendingExposedTools = tools;
    this.state.distributed.registration = "pending";
    this.changed();
    if (this.acknowledgeTimer) clearTimeout(this.acknowledgeTimer);
    this.acknowledgeTimer = setTimeout(() => {
      this.acknowledgeTimer = undefined;
      if (this.sockets.get("distributed") === slot && slot.live)
        this.finishRegistration("sent");
    }, 1500);
  }
  private finishRegistration(result: "sent" | "acknowledged" | "failed") {
    const node = this.state.distributed;
    if (node.registration !== "pending" && node.registration !== "sent") return;
    if (node.registration === "pending")
      node.exposedTools = node.pendingExposedTools;
    node.registration = result;
    if (result === "failed") node.exposedTools = [];
    if (this.acknowledgeTimer) clearTimeout(this.acknowledgeTimer);
    this.acknowledgeTimer = undefined;
    node.pendingExposedTools = [];
    this.changed();
  }
  private async heartbeat(slot: Slot) {
    try {
      if (this.sockets.get("distributed") !== slot || !slot.live) return;
      const config = (await this.ports.settings.read("distributed")).config;
      if (this.sockets.get("distributed") !== slot || !slot.live) return;
      const localIPs = [
        ...new Set(
          Object.values(os.networkInterfaces())
            .flatMap((v) => v ?? [])
            .filter((v) => !v.internal)
            .map((v) => v.address)
        ),
      ].sort();
      slot.protocol.sendReportIp({
        localIPs: localIPs.length ? localIPs : ["127.0.0.1"],
        publicIP: "",
        serverName: config.serverName,
      });
      this.state.distributed.lastHeartbeat = Date.now();
      this.changed();
      if (this.catalog !== JSON.stringify(await this.ports.registry.describe()))
        this.registerTools();
    } catch (error) {
      if (slot.live) this.fail(error);
    }
  }
  private scheduleRetry(endpoint: VcpEndpoint, old: Slot) {
    if (this.closing || !this.state.desired || this.retries.has(endpoint))
      return;
    const attempt = (this.attempts.get(endpoint) ?? 0) + 1;
    this.attempts.set(endpoint, attempt);
    const timer = setTimeout(
      () => {
        this.retries.delete(endpoint);
        void this.track(
          this.serial(async () => {
            if (this.closing || !this.state.desired) return;
            if (!(await this.autoConnect())) return;
            if (
              this.sockets.get(endpoint) &&
              this.sockets.get(endpoint) !== old
            )
              return;
            await this.retire(endpoint);
            await this.drainRetired();
            if (!this.closing && this.state.desired) {
              this.state.connection.reconnectAttempts++;
              this.open(endpoint);
            }
          })
        ).catch((e) => this.fail(e));
      },
      this.ports.retryMs ??
        Math.min(30000, 1000 * 2 ** Math.min(attempt - 1, 5)) +
          Math.random() * 500
    );
    this.retries.set(endpoint, timer);
  }
  private async waitClosed(slot: Slot) {
    if (slot.hasClosed) return;
    const wait = async (ms: number) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          slot.closed.then(() => true),
          new Promise<false>((r) => {
            timer = setTimeout(() => r(false), ms);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    if (!(await wait(1500))) {
      slot.socket.terminate?.();
      if (!(await wait(1000)))
        throw new ToolRuntimeError(
          "VCP_CLOSE_PENDING",
          "VCP 旧连接仍在关闭，请稍后重试"
        );
    }
  }
  private async retire(endpoint: VcpEndpoint) {
    const retry = this.retries.get(endpoint);
    if (retry) clearTimeout(retry);
    this.retries.delete(endpoint);
    const slot = this.sockets.get(endpoint);
    if (!slot) return;
    this.sockets.delete(endpoint);
    slot.live = false;
    slot.protocol.abortAllInFlight();
    if (slot.timer) clearInterval(slot.timer);
    if (!slot.hasClosed) {
      this.retired.add(slot);
      try {
        slot.socket.close(1000, "AIO connection closed");
      } catch {
        slot.socket.terminate?.();
      }
      await this.waitClosed(slot);
    }
    this.state.endpoints[endpoint] = "disconnected";
  }
  private async drainRetired() {
    await Promise.all([...this.retired].map((slot) => this.waitClosed(slot)));
  }
  private async retireAll() {
    if (this.startupRetry) clearTimeout(this.startupRetry);
    this.startupRetry = undefined;
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    // Revoke ingress synchronously before draining factories and physical sockets.
    for (const slot of this.sockets.values()) {
      slot.live = false;
      slot.protocol.abortAllInFlight();
      if (slot.timer) clearInterval(slot.timer);
    }
    this.resetDistributed();
    try {
      await this.bridge.clear();
    } finally {
      await Promise.all(endpoints.map((e) => this.retire(e)));
      this.updateStatus();
    }
  }
  async call(method: string, payload: unknown) {
    assertArguments(payload);
    if (this.closing)
      throw new ToolRuntimeError("VCP_RUNTIME_STOPPED", "VCP 服务正在退出");
    const keys = Object.keys(payload);
    if (method === "vcpRuntime.resolveToolMedia") {
      const binding = payload.vcpLocal;
      assertArguments(binding);
      if (
        keys.some((key) => key !== "path" && key !== "vcpLocal") ||
        typeof payload.path !== "string" ||
        typeof binding.root !== "string" ||
        typeof binding.server !== "string" ||
        (binding.output !== undefined && typeof binding.output !== "string"))
        throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 附件引用无效");
      const { root, server, output } = binding;
      return this.resolveToolMediaPath({
        path: payload.path,
        vcpLocal: { root, server, ...(typeof output === "string" ? { output } : {}) },
      });
    }
    if (method === "vcpRuntime.clearMessages") {
      if (keys.some((k) => !["operationId", "expectedSequence"].includes(k)))
        throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 清空参数无效");
      const result = await this.history.clear(
        payload.operationId as string,
        payload.expectedSequence as number
      );
      this.changed();
      return result;
    }
    if (keys.length)
      throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 控制请求参数无效");
    if (method === "vcpRuntime.read") return this.read();
    if (method === "vcpRuntime.connect") {
      await this.connect();
      return this.read();
    }
    if (method === "vcpRuntime.disconnect") {
      await this.disconnect();
      return this.read();
    }
    if (method === "vcpRuntime.reconnect") {
      await this.reconnect();
      return this.read();
    }
    if (method === "vcpRuntime.registerTools") {
      await this.registerNow();
      return this.read();
    }
    if (method === "vcpRuntime.refreshBridge") {
      await this.bridge.refresh();
      return this.read();
    }
    throw new ToolRuntimeError("VCP_METHOD_UNKNOWN", "未知 VCP 控制方法");
  }
  async shutdown() {
    if (this.closing) return;
    this.closing = true;
    this.state.desired = false;
    if (this.eventTimer) clearTimeout(this.eventTimer);
    try {
      await this.lifecycle.catch(() => {});
      await this.retireAll();
    } finally {
      await Promise.allSettled(this.work);
      await this.history.shutdown();
    }
  }
}
