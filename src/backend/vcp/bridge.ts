// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { validateSettingsFields } from "../tools/settings-schema";
import { randomUUID } from "node:crypto";
import { stableJson } from "../../shared/runtime/json";
import {
  canonicalVcpBridgeId,
  LEGACY_CONTEXT_BRIDGE,
  VCP_CONTEXT_BRIDGE,
} from "../../shared/vcp/agent-contribution";
import type { BackendToolRegistry } from "../tools/registry";
import {
  ToolRuntimeError,
  assertJson,
  type ToolCallContext,
  type ToolService,
  type ToolMethod,
} from "../tools/types";
import { isToolId } from "../../shared/runtime/tool-id";
import {
  bridgeMethodName,
  isBridgeCommandDisabled,
  readBridgeParameters,
  vcpSettingsFields,
  normalizeVcpResult,
} from "../../shared/vcp/bridge";
import type {
  ExecuteVcpToolRequest,
  VcpBridgeCommand,
  VcpBridgeManifest,
  VcpToolExecutionResult,
  VcpToolStatusData,
} from "../../shared/vcp/distributed";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import type {
  VcpConfig,
  VcpDistributedConfig,
} from "../../shared/vcp/settings";
import { storeVcpToolMedia } from "./tool-media";
import { localVcpConnection } from "./local-tool-media";
interface Pending {
  resolve: (value: JsonValue) => void;
  reject: (e: Error) => void;
  cleanup: () => void;
  context: ToolCallContext;
  remoteId?: string;
  ackFingerprint?: string;
}
const failed = (message: string) =>
  new ToolRuntimeError("VCP_REMOTE_FAILED", message);

function initialResponseTimeoutMs(manifest: VcpBridgeManifest): number {
  // ResolveContext is a hybrid service but its first reply already contains
  // the finished image transcription and retrieval, not an asynchronous ACK.
  const contextBridge = manifest.name === VCP_CONTEXT_BRIDGE;
  if (!contextBridge && manifest.pluginType !== "synchronous") return 30_000;
  // Allow five seconds for the final reply after the plugin's execution budget.
  const timeout = manifest.communication?.timeout;
  const executionMs =
    typeof timeout === "number" && Number.isSafeInteger(timeout) && timeout > 0
      ? timeout
      : contextBridge
        ? 115_000
        : 60_000;
  return Math.min(executionMs + 5_000, 2_147_483_647);
}

/** Dynamic services and remote waits have the same backend lease as ordinary tools. */
export class VcpBridge {
  manifests: VcpBridgeManifest[] = [];
  status: "idle" | "fetching" | "ready" | "error" = "idle";
  private pending = new Map<string, Pending>();
  private jobs = new Map<string, Pending>();
  private registryQueue: Promise<unknown> = Promise.resolve();
  catalogRevision = 0;
  private registered = false;
  private functionCall = false;
  private epoch = 0;
  private appliedFingerprint = "";
  private manifestCompletion?: Promise<void>;
  private manifestRequest?: {
    id: string;
    timer: ReturnType<typeof setTimeout>;
    resolve: () => void;
    reject: (e: Error) => void;
  };
  constructor(
    private registry: BackendToolRegistry,
    private config: () => Promise<VcpDistributedConfig>,
    private send: (data: unknown) => void,
    private current: () => boolean,
    private changed: () => void,
    private connection: () => VcpConfig | undefined,
    private media: Omit<Parameters<typeof storeVcpToolMedia>[2], "connection">
  ) {}
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.registryQueue.catch(() => {}).then(fn);
    this.registryQueue = task;
    return task;
  }
  async refresh() {
    if (this.manifestRequest) return this.manifestCompletion;
    if (!this.current()) throw failed("VCP 分布式连接尚未建立");
    if (!(await this.config()).enableBridge)
      throw failed("请先启用 VCP 工具桥接");
    if (this.manifestRequest) return this.manifestCompletion;
    this.status = "fetching";
    this.changed();
    const completion = new Promise<void>((resolve, reject) => {
      const id = randomUUID(),
        timer = setTimeout(() => {
          if (this.manifestRequest?.id !== id) return;
          this.manifestRequest = undefined;
          this.status = "error";
          this.changed();
          reject(failed("VCP 工具清单读取超时，请重试"));
        }, 10000);
      this.manifestRequest = { id, timer, resolve, reject };
      try {
        this.send({
          type: "get_vcp_manifests",
          data: {
            requestId: id,
            client: "aio-hub",
            version: "1.0.0",
            features: ["configSchema", "functionCall", VCP_CONTEXT_BRIDGE],
          },
        });
      } catch (e) {
        clearTimeout(timer);
        this.manifestRequest = undefined;
        this.status = "error";
        reject(e);
      }
    });
    this.manifestCompletion = completion;
    return completion;
  }
  private validate(value: unknown): VcpBridgeManifest[] {
    assertJson(value);
    if (!Array.isArray(value) || value.length > 512)
      throw failed("VCP 工具清单数量无效");
    const ids = new Set<string>();
    for (const item of value) {
      if (
        !item ||
        typeof item !== "object" ||
        Array.isArray(item) ||
        typeof item.name !== "string" ||
        !isToolId("vcp:" + item.name) ||
        ids.has(item.name) ||
        (item.agentCallable !== undefined &&
          typeof item.agentCallable !== "boolean") ||
        !item.capabilities ||
        typeof item.capabilities !== "object" ||
        Array.isArray(item.capabilities) ||
        !Array.isArray(item.capabilities.invocationCommands) ||
        item.capabilities.invocationCommands.length > 256
      )
        throw failed("VCP 工具清单格式无效，请检查服务端插件");
      for (const key of ["description", "displayName", "version"]) {
        if (item[key] !== undefined && typeof item[key] !== "string")
          throw failed("VCP 工具描述格式无效");
      }
      const macroNames = item.capabilities.contextMacros;
      if (
        macroNames !== undefined &&
        (!Array.isArray(macroNames) ||
          macroNames.some(
            (name) => typeof name !== "string" || !name || /[{}\r\n]/.test(name)
          ))
      )
        throw failed("VCP 环境宏清单格式无效");
      if (item.configSchema !== undefined) {
        if (
          !item.configSchema ||
          typeof item.configSchema !== "object" ||
          Array.isArray(item.configSchema) ||
          Object.keys(item.configSchema).length > 256
        )
          throw failed("VCP 工具配置格式无效");
        for (const [key, schema] of Object.entries(item.configSchema)) {
          if (
            !key ||
            key.length > 256 ||
            !schema ||
            typeof schema !== "object" ||
            Array.isArray(schema) ||
            typeof schema.type !== "string"
          )
            throw failed("VCP 工具配置格式无效");
        }
      }
      const fields = vcpSettingsFields(
        item.configSchema as VcpBridgeManifest["configSchema"]
      );
      if (fields.some((field) => field.name === "command"))
        throw failed("VCP 配置字段与命令选择冲突");
      validateSettingsFields(fields);
      ids.add(item.name);
      const commands = new Set<string>();
      for (const cmd of item.capabilities.invocationCommands as any[]) {
        const name = bridgeMethodName(
          cmd,
          item.capabilities.invocationCommands as unknown as VcpBridgeCommand[]
        );
        const invocation = cmd?.invocation;
        if (
          invocation !== undefined &&
          (!invocation ||
            typeof invocation !== "object" ||
            Array.isArray(invocation) ||
            (invocation.injectCommand === false
              ? invocation.command !== undefined
              : (invocation.injectCommand !== undefined &&
                  invocation.injectCommand !== true) ||
                typeof invocation.command !== "string" ||
                !invocation.command.trim()))
        )
          throw failed("VCP 命令调用映射无效");
        const remoteCommand = invocation?.command || cmd?.command || name;
        if (
          typeof name !== "string" ||
          !name ||
          name.length > 256 ||
          commands.has(name) ||
          typeof remoteCommand !== "string" ||
          !remoteCommand ||
          remoteCommand.length > 256 ||
          ["__proto__", "constructor", "prototype", "then"].includes(
            remoteCommand
          ) ||
          ["__proto__", "constructor", "prototype", "then"].includes(name) ||
          (cmd.displayName !== undefined &&
            typeof cmd.displayName !== "string") ||
          (cmd.shortDescription !== undefined &&
            (typeof cmd.shortDescription !== "string" ||
              cmd.shortDescription.length > 131072)) ||
          (cmd.example !== undefined && typeof cmd.example !== "string") ||
          typeof cmd.description !== "string" ||
          cmd.description.length > 131072
        )
          throw failed("VCP 命令清单格式无效");
        const parameters = readBridgeParameters(cmd)?.parameters ?? [];
        const names = new Set<string>();
        if (parameters.length > 256) throw failed("VCP 命令参数过多");
        for (const parameter of parameters) {
          if (
            !parameter ||
            typeof parameter.name !== "string" ||
            !parameter.name ||
            parameter.name.length > 256 ||
            names.has(parameter.name) ||
            typeof parameter.type !== "string" ||
            !parameter.type ||
            parameter.type.length > 256 ||
            (parameter.required !== undefined &&
              typeof parameter.required !== "boolean") ||
            (parameter.description !== undefined &&
              typeof parameter.description !== "string")
          )
            throw failed("VCP 命令参数格式无效");
          names.add(parameter.name);
        }
        commands.add(name);
      }
    }
    // During a server upgrade the new plugin takes precedence over its old name.
    const plugins = structuredClone(value) as unknown as VcpBridgeManifest[];
    return ids.has(VCP_CONTEXT_BRIDGE)
      ? plugins.filter((m) => m.name !== LEGACY_CONTEXT_BRIDGE)
      : plugins;
  }
  async receiveManifests(
    requestId: string,
    plugins: unknown,
    features?: string[]
  ) {
    if (!this.current()) return;
    const pending = this.manifestRequest;
    if (pending && requestId && pending.id !== requestId) return;
    const epoch = this.epoch;
    try {
      const manifests = this.validate(plugins);
      await this.apply(manifests);
      if (epoch !== this.epoch || !this.current()) return;
      this.functionCall =
        Array.isArray(features) && features.includes("functionCall");
      this.manifests = manifests;
      this.status = "ready";
      if (pending && this.manifestRequest === pending) {
        clearTimeout(pending.timer);
        this.manifestRequest = undefined;
        pending.resolve();
      }
      this.changed();
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.status = "error";
      if (pending && this.manifestRequest === pending) {
        clearTimeout(pending.timer);
        this.manifestRequest = undefined;
        pending.reject(error as Error);
      }
      this.changed();
      throw error;
    }
  }
  async apply(manifests = this.manifests) {
    const epoch = this.epoch;
    return this.serial(async () => {
      const config = await this.config();
      if (epoch !== this.epoch) return;
      const fingerprint = JSON.stringify([
        manifests,
        config.enableBridge,
        [...config.disabledBridgeToolIds].sort(),
      ]);
      if (
        this.registered &&
        this.current() &&
        this.appliedFingerprint === fingerprint
      )
        return;
      if (this.registered) {
        await this.registry.unregisterFactory("vcp-bridge");
        this.registered = false;
        this.catalogRevision++;
      }
      if (!config.enableBridge || !this.current() || epoch !== this.epoch)
        return;
      const services: ToolService[] = manifests
        .map((m) => ({
          ...m,
          name: canonicalVcpBridgeId(m.name),
          remoteName: m.name,
        }))
        .filter((m) => !config.disabledBridgeToolIds.includes(m.name))
        .map((m) => ({
          id: "vcp:" + m.name,
          name: m.displayName || m.name,
          description:
            m.description || "VCP 桥接工具：" + (m.displayName || m.name),
          settingsFields: vcpSettingsFields(m.configSchema),
          defaultSettings: Object.fromEntries(
            Object.entries(m.configSchema ?? {})
              .filter(([, schema]) => schema.default !== undefined)
              .map(([key, schema]) => [key, schema.default])
          ),
          methods: m.capabilities.invocationCommands.flatMap<ToolMethod>(
            (c) => {
              const command = bridgeMethodName(
                c,
                m.capabilities.invocationCommands
              )!;
              const remoteCommand =
                c.invocation?.command || c.command || command;
              const disabled = (settings: VcpDistributedConfig) =>
                isBridgeCommandDisabled(
                  settings.disabledBridgeToolIds,
                  m.name,
                  c,
                  command
                );
              if (disabled(config)) return [];
              const declared = readBridgeParameters(c);
              const parameters = declared?.parameters ?? [];
              return {
                timeoutPolicy: "domain" as const,
                metadata: {
                  name: command,
                  displayName: c.displayName || command,
                  description: c.description,
                  parameters,
                  bridgeNative: declared
                    ? {
                        ...(c.shortDescription
                          ? { description: c.shortDescription }
                          : {}),
                        ...(declared.schema ? { schema: declared.schema } : {}),
                      }
                    : null,
                  returnType: "Promise<any>",
                  // 旧版上下文桥的清单缺少 agentCallable，仍按内部服务处理。
                  agentCallable:
                    m.agentCallable !== false && m.name !== VCP_CONTEXT_BRIDGE,
                  distributedExposed: false,
                  ...(c.example ? { example: c.example } : {}),
                },
                invoke: async (args, context) => {
                  const saved = await this.config();
                  context.signal.throwIfAborted();
                  if (
                    !saved.enableBridge ||
                    saved.disabledBridgeToolIds.includes(m.name) ||
                    disabled(saved)
                  )
                    throw failed("此 VCP 桥接命令已关闭");
                  // Older context bridges accept only messages. Preserve their RAG result
                  // and let the context processor report missing environment support.
                  if (
                    m.name === VCP_CONTEXT_BRIDGE &&
                    args.environment &&
                    !parameters.some(
                      (parameter) => parameter.name === "environment"
                    )
                  ) {
                    args = { messages: args.messages };
                  }
                  const connection = this.connection();
                  const value = await this.execute(
                    m.remoteName,
                    initialResponseTimeoutMs(m),
                    c.invocation?.injectCommand === false
                      ? undefined
                      : remoteCommand,
                    args,
                    context
                  );
                  const current = this.connection();
                  const local =
                    current &&
                    connection?.wsUrl === current.wsUrl &&
                    connection.vcpPath === current.vcpPath &&
                    connection.useLocalToolMedia
                      ? await localVcpConnection(current)
                      : undefined;
                  return storeVcpToolMedia(
                    value,
                    { plugin: m.name, command: remoteCommand, args },
                    { ...this.media, connection: local },
                    context.signal
                  );
                },
              };
            }
          ),
        }));
      await this.registry.registerFactory({
        id: "vcp-bridge",
        create: () => services,
      });
      this.registered = true;
      this.catalogRevision++;
      this.appliedFingerprint = fingerprint;
    });
  }
  private execute(
    toolName: string,
    timeoutMs: number,
    command: string | undefined,
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    if (!this.current())
      return Promise.reject(failed("VCP 连接已断开，请重新连接"));
    if (this.pending.size >= 64)
      return Promise.reject(failed("VCP 在途桥接调用过多，请稍后重试"));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        this.finish(
          pending,
          undefined,
          failed("VCP 调用等待已取消；远端执行状态请在服务端查看")
        );
      };
      const pending: Pending = {
        resolve,
        reject,
        context,
        cleanup: () => {
          if (timer) clearTimeout(timer);
          context.signal.removeEventListener("abort", abort);
          this.pending.delete(id);
          if (pending.remoteId) this.jobs.delete(pending.remoteId);
        },
      };
      context.signal.addEventListener("abort", abort, { once: true });
      this.pending.set(id, pending);
      timer = setTimeout(
        () =>
          this.finish(
            pending,
            undefined,
            failed(
              `AIO 等待 VCP 响应超时（${timeoutMs / 1000} 秒），远端工具可能仍在执行。请在服务端确认结果后再重试。`
            )
          ),
        timeoutMs
      );
      if (context.signal.aborted) {
        abort();
        return;
      }
      try {
        const toolArgs = { ...args };
        if (command === undefined) delete toolArgs.command;
        else toolArgs.command = command;
        // HumanTool reserves tool_name for routing; keep plugin-owned fields intact.
        const data: ExecuteVcpToolRequest =
          this.functionCall && !("tool_name" in toolArgs)
            ? { requestId: id, call: { name: toolName, arguments: toolArgs } }
            : { requestId: id, toolName, toolArgs };
        this.send({ type: "execute_vcp_tool", data });
      } catch (e) {
        this.finish(pending, undefined, e as Error);
      }
    });
  }
  private finish(pending: Pending, value?: JsonValue, error?: Error) {
    pending.cleanup();
    if (error) pending.reject(error);
    else pending.resolve(value ?? null);
  }
  receiveResult(requestId: string, response: VcpToolExecutionResult) {
    const pending = this.pending.get(requestId) || this.jobs.get(requestId);
    if (!pending) return;
    if (!response || response.status !== "success") {
      this.finish(
        pending,
        undefined,
        failed(
          typeof response?.error === "string"
            ? response.error.slice(0, 4000)
            : "VCP 远程工具执行失败"
        )
      );
      return;
    }
    if (response.result?.taskId) {
      try {
        assertJson(response.result);
        const fingerprint = stableJson(response.result);
        if (pending.remoteId && fingerprint === pending.ackFingerprint) return;
        if (!pending.remoteId) pending.ackFingerprint = fingerprint;
      } catch {
        this.finish(pending, undefined, failed("VCP 工具结果格式无效"));
        return;
      }
    }
    if (
      !pending.remoteId &&
      typeof response.result?.taskId === "string" &&
      response.result.taskId
    ) {
      const remoteId = response.result.taskId;
      if (remoteId.length > 256 || this.jobs.has(remoteId)) {
        this.finish(pending, undefined, failed("VCP 异步任务身份重复或无效"));
        return;
      }
      // Switch from initial-response timeout to the resource lease; progress/final result settle this same durable task.
      pending.cleanup();
      pending.remoteId = remoteId;
      const abort = () =>
        this.finish(
          pending,
          undefined,
          failed("VCP 调用等待已取消；远端执行状态请在服务端查看")
        );
      pending.cleanup = () => {
        pending.context.signal.removeEventListener("abort", abort);
        this.jobs.delete(remoteId);
        this.pending.delete(requestId);
      };
      pending.context.signal.addEventListener("abort", abort, { once: true });
      this.jobs.set(remoteId, pending);
      this.pending.set(requestId, pending);
      pending.context.reportProgress("远程任务已受理");
      if (pending.context.signal.aborted) abort();
      return;
    }
    try {
      const value = normalizeVcpResult(response.result);
      assertJson(value ?? null);
      this.finish(pending, value ?? null);
    } catch {
      this.finish(pending, undefined, failed("VCP 工具结果格式无效"));
    }
  }
  receiveStatus(data: VcpToolStatusData) {
    const id = data.job_id || data.taskId;
    const pending = this.jobs.get(id) || this.pending.get(id);
    if (!pending) return;
    if (data.status === "failed" || data.status === "error") {
      this.finish(
        pending,
        undefined,
        failed(
          String(data.content || data.message || "VCP 远程任务失败").slice(
            0,
            4000
          )
        )
      );
      return;
    }
    pending.context.reportProgress(
      String(data.content || data.message || "远程任务执行中").slice(0, 4000),
      typeof data.progress === "number"
        ? Math.max(0, Math.min(100, data.progress)) / 100
        : undefined
    );
  }
  async clear() {
    this.epoch++;
    if (this.manifestRequest) {
      const p = this.manifestRequest;
      this.manifestRequest = undefined;
      clearTimeout(p.timer);
      p.reject(failed("VCP 连接已断开"));
    }
    for (const p of this.pending.values())
      this.finish(
        p,
        undefined,
        failed("VCP 连接已断开，远程执行状态请在服务端查看")
      );
    this.manifests = [];
    this.functionCall = false;
    this.status = "idle";
    await this.serial(async () => {
      this.appliedFingerprint = "";
      if (this.registered) {
        await this.registry.unregisterFactory("vcp-bridge");
        this.registered = false;
        this.catalogRevision++;
      }
    });
    this.changed();
  }
}
