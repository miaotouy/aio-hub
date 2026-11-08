// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  PluginChatSettingsRegistry,
  PluginChatSettingsError,
} from "../shared/runtime/plugin-chat-settings";
import { randomUUID } from "node:crypto";
import {
  readPluginChatTransfer,
  writePluginChatTransfer,
} from "./host/plugin-chat-transfer";
import { pluginChatDescriptor } from "../shared/runtime/plugin-chat";
import type { ContextProcessor } from "../tools/llm-chat/types/pipeline";
import { createInterface } from "node:readline";
import { PluginStorage } from "./host/plugin-storage";
import { pathToFileURL } from "node:url";
import type { JsPluginExport, PluginContext } from "../services/plugin-types";
import type { ToolContext } from "../services/types";
import type { ToolArguments } from "../shared/runtime/tools";
import type { EnvironmentSettings } from "../shared/runtime/environment";
import {
  assertArguments,
  assertJson,
  validateArguments,
} from "../backend/tools/types";

// The process is a lifetime/crash boundary for trusted installed code, not a sandbox.
let plugin: JsPluginExport | undefined;
let environment: EnvironmentSettings = {};
let declared: unknown[] = [];
let closing = false;
let deactivated = false;
const processors = new Map<
  string,
  { token: string; processor: ContextProcessor }
>();
const processorRegistrations = () =>
  [...processors.values()].map(({ token, processor }) => ({
    token,
    descriptor: pluginChatDescriptor(processor),
  }));
function publishProcessors() {
  send({
    type: "event",
    event: "plugin_processors",
    data: processorRegistrations(),
  });
}
let storage: PluginStorage | undefined;
let currentPluginId = "";
let chatSettings: PluginChatSettingsRegistry | undefined;
const settingsRegistry = () => {
  if (closing || !chatSettings) throw new Error("插件上下文已关闭");
  return chatSettings;
};
async function deactivate() {
  closing = true;
  for (const call of calls.values()) call.abort();
  if (!deactivated) {
    deactivated = true;
    try {
      await plugin?.deactivate?.();
    } finally {
      await storage?.close();
    }
  }
}
let nextRequest = 0;
const pending = new Map<
  number,
  { resolve(value: unknown): void; reject(error: Error): void }
>();
const calls = new Map<string, AbortController>();
const reserved = new Set([
  "activate",
  "deactivate",
  "getMetadata",
  "then",
  "constructor",
  "__proto__",
  "prototype",
]);
const send = (frame: unknown) =>
  process.stdout.write(JSON.stringify(frame) + "\n");
const reply = (id: number, data: unknown) => {
  assertJson(data);
  send({ id, type: "result", data });
};
const request = (
  method: string,
  args: ToolArguments = {}
): Promise<unknown> => {
  if (pending.size >= 128)
    return Promise.reject(new Error("插件上下文请求过多"));
  const requestId = ++nextRequest;
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    send({
      type: "event",
      event: "plugin_context",
      data: { requestId, method, args },
    });
  });
};
const context: PluginContext = {
  get pluginId() {
    return currentPluginId;
  },
  settings: {
    get: async <T>(key: string) =>
      (await request("settings.get", { key })) as T | undefined,
    getAll: async () =>
      (await request("settings.getAll")) as Record<string, unknown>,
    set: async (key, value) => {
      await request("settings.set", { key, value });
    },
  },
  environment: {
    get: () => structuredClone(environment),
    getPath: (key) =>
      String(
        environment[
          (
            {
              ffmpeg: "ffmpegPath",
              ffprobe: "ffprobePath",
              git: "gitPath",
            } as const
          )[key]
        ] ?? ""
      ),
    getRuntimeCommand: (key) =>
      environment.runtimes?.[
        (
          {
            javascript: "javascriptCommand",
            python: "pythonCommand",
            shell: "shellCommand",
            powershell: "powershellCommand",
          } as const
        )[key]
      ] ?? "",
    getDocumentConverterPath: (key) =>
      environment.documentConverters?.[
        ({ libreOffice: "libreOfficePath", abiWord: "abiWordPath" } as const)[
          key
        ]
      ] ?? "",
  },
  storage: {
    getDataDir: () => storage!.api.getDataDir(),
    readText: (filename) => storage!.api.readText(filename),
    readBinary: (filename) => storage!.api.readBinary(filename),
    writeText: (filename, data) => storage!.api.writeText(filename, data),
    writeBinary: (filename, data) => storage!.api.writeBinary(filename, data),
    exists: (filename) => storage!.api.exists(filename),
    remove: (filename) => storage!.api.remove(filename),
    readDir: (filename) => storage!.api.readDir(filename),
  },
  chat: {
    registerProcessor: (processor: ContextProcessor) => {
      if (closing || typeof processor?.execute !== "function")
        throw new Error("插件上下文处理器不可用");
      const descriptor = pluginChatDescriptor(processor);
      validateArguments(descriptor);
      if (processors.size >= 128 && !processors.has(descriptor.id))
        throw new Error("插件上下文处理器数量过多");
      processors.set(descriptor.id, {
        token: randomUUID(),
        processor: {
          ...descriptor,
          execute: processor.execute.bind(processor),
        },
      });
      publishProcessors();
    },
    unregisterProcessor: (id: string) => {
      processors.delete(id);
      publishProcessors();
    },
    registerSettingsSection: (section) =>
      settingsRegistry().registerSection(section),
    registerSettingItem: (title, item) =>
      settingsRegistry().registerItem(title, item),
    unregisterSettingsSection: (title) =>
      settingsRegistry().unregisterSection(title),
    unregisterSettingItem: (title, id) =>
      settingsRegistry().unregisterItem(title, id),
  },
};
async function metadata() {
  if (!plugin) throw new Error("插件尚未激活");
  if (plugin.getMetadata) {
    const value = await plugin.getMetadata();
    assertArguments(value);
    if (!Array.isArray(value.methods)) throw new Error("插件方法目录无效");
    return value;
  }
  const methods = [...declared];
  for (const key of Object.keys(plugin))
    if (
      !reserved.has(key) &&
      typeof plugin[key] === "function" &&
      !methods.some((v) => (v as { name?: unknown })?.name === key)
    )
      methods.push({ name: key, parameters: [], returnType: "any" });
  return { methods };
}
async function receive(input: unknown) {
  assertArguments(input);
  const id = input.id as number;
  if (!Number.isSafeInteger(id)) throw new Error("插件请求身份无效");
  const p = input.params ?? {};
  assertArguments(p);
  if (input.method === "context_result") {
    const waiter = pending.get(p.requestId as number);
    pending.delete(p.requestId as number);
    if (p.error) waiter?.reject(new Error(String(p.error)));
    else waiter?.resolve(p.value === null && p.missing ? undefined : p.value);
    reply(id, null);
    return;
  }
  if (input.method === "shutdown") {
    try {
      await deactivate();
    } finally {
      process.exit(0);
    }
  }
  if (input.method === "deactivate") {
    await deactivate();
    reply(id, null);
    return;
  }
  if (closing) throw new Error("插件正在退出");
  if (input.method === "load") {
    if (plugin || typeof p.entry !== "string") throw new Error("插件入口无效");
    if (typeof p.applicationRoot !== "string" || typeof p.pluginId !== "string")
      throw new Error("插件数据目录无效");
    currentPluginId = p.pluginId;
    chatSettings = new PluginChatSettingsRegistry(currentPluginId, () =>
      send({
        type: "event",
        event: "plugin_chat_settings",
        data: chatSettings!.snapshot(),
      })
    );
    storage = new PluginStorage(p.applicationRoot, p.pluginId);
    environment = p.environment as EnvironmentSettings;
    declared = Array.isArray(p.methods) ? p.methods : [];
    const module = await import(pathToFileURL(p.entry).href);
    if (!module.default || typeof module.default !== "object")
      throw new Error("插件需要默认导出对象");
    plugin = module.default;
    await plugin!.activate?.(context);
    reply(id, { loaded: true });
  } else if (input.method === "describe") {
    reply(id, {
      ...(await metadata()),
      processors: processorRegistrations(),
      chatSettings: chatSettings!.snapshot(),
    });
  } else if (input.method === "process_context") {
    const registration = processors.get(String(p.processorId));
    if (
      !registration ||
      registration.token !== p.token ||
      typeof p.input !== "string" ||
      typeof p.output !== "string"
    )
      throw new Error("插件上下文处理器已变化");
    const controller = new AbortController();
    const taskId = String(p.taskId);
    calls.set(taskId, controller);
    try {
      const working = await readPluginChatTransfer(p.input);
      Object.defineProperty(working, "signal", { value: controller.signal });
      await registration.processor.execute(working);
      controller.signal.throwIfAborted();
      if (closing || processors.get(String(p.processorId)) !== registration)
        throw new Error("插件上下文处理器已变化");
      await writePluginChatTransfer(p.output, {
        messages: working.messages,
        logs: working.logs,
        sharedData: working.sharedData,
      });
      reply(id, null);
    } finally {
      calls.delete(taskId);
    }
  } else if (input.method === "invoke") {
    const name = p.method;
    if (
      typeof name !== "string" ||
      reserved.has(name) ||
      !plugin ||
      !Object.prototype.hasOwnProperty.call(plugin, name) ||
      typeof plugin[name] !== "function"
    )
      throw new Error("插件方法不可用");
    assertArguments(p.args);
    environment = p.environment as EnvironmentSettings;
    const taskId = String(p.taskId);
    const controller = new AbortController();
    calls.set(taskId, controller);
    try {
      const toolContext: ToolContext = {
        signal: controller.signal,
        taskId,
        requestId: taskId,
        isAsync: true,
        ...(p.agent
          ? { agent: p.agent as unknown as ToolContext["agent"] }
          : {}),
        reportStatus: (message, value) =>
          send({
            type: "event",
            event: "plugin_progress",
            data: {
              taskId,
              message,
              ...(value === undefined ? {} : { value }),
            },
          }),
      };
      const outcome = await Promise.resolve()
        .then(() => plugin![name]!(p.args, toolContext))
        .then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error })
        );
      // Publish metadata at a completed invocation boundary; discovery stays responsive during CPU work.
      try {
        send({
          type: "event",
          event: "plugin_methods",
          data: await metadata(),
        });
      } catch {
        send({
          type: "event",
          event: "plugin_methods",
          data: { methods: [], invalid: true },
        });
      }
      if (!outcome.ok) throw outcome.error;
      reply(id, outcome.value === undefined ? null : outcome.value);
    } finally {
      calls.delete(taskId);
    }
  } else throw new Error("插件控制请求无效");
}
createInterface({ input: process.stdin }).on("line", (line) => {
  let input: unknown;
  try {
    input = JSON.parse(line);
  } catch {
    return;
  }
  void receive(input).catch((error) => {
    const id = (input as { id?: unknown })?.id;
    if (Number.isSafeInteger(id))
      send({
        id,
        type: "error",
        data:
          error instanceof PluginChatSettingsError
            ? error.message
            : "JavaScript 插件加载或执行失败，请检查入口与运行配置",
        ...(error instanceof PluginChatSettingsError
          ? { code: error.code }
          : {}),
      });
  });
});
