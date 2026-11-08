// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PluginPackages } from "../../background-runtime/host/plugin-packages";
import { applicationPath } from "../../background-runtime/host/application-files";
import type { FileRecycleRequest } from "../../background-runtime/host/file-recycle";
import type { JsonValue } from "../../shared/runtime/tools";
import {
  assertArguments,
  ToolRuntimeError,
  type ToolService,
} from "../tools/types";
import { PluginManagement } from "./management";
import { BackendPluginRuntime } from "./runtime";
import { pluginError, pluginId } from "./catalog";
import { PLUGIN_PACKAGE_TOOL_ID } from "../../shared/runtime/plugins";
export function createPluginPackageTool(
  root: string,
  management: PluginManagement,
  runtime: BackendPluginRuntime,
  recycle?: (
    request: FileRecycleRequest,
    signal: AbortSignal
  ) => Promise<unknown>
): ToolService {
  let packages: PluginPackages | undefined;
  async function expected(
    args: Record<string, unknown>,
    id: string,
    allowMissing: boolean,
    allowDevelopment = false
  ) {
    if (args.id !== id)
      pluginError(
        "PLUGIN_PACKAGE_CHANGED",
        "插件包与预检结果不一致，请重新选择文件"
      );
    const entry = (await management.readCatalog()).entries.find(
      (e) => e.id === id
    );
    if (entry?.devMode && !allowDevelopment)
      pluginError(
        "PLUGIN_DEVELOPMENT_SOURCE",
        "开发目录中的插件请在源码仓库管理"
      );
    if (
      (!entry && !allowMissing) ||
      (entry?.revision ?? null) !== args.expectedRevision
    )
      pluginError("VERSION_CONFLICT", "插件已更新，请刷新列表并重新确认");
  }
  return {
    id: PLUGIN_PACKAGE_TOOL_ID,
    name: "插件包管理",
    description: "预检、安装及移除插件包",
    start() {
      packages = new PluginPackages({
        root,
        trashItem: async () => {
          pluginError(
            "PLUGIN_PACKAGE_UNAVAILABLE",
            "插件移除服务暂不可用，请重试"
          );
        },
        emit: () => {},
        async trashPlugin(id, target, args, signal) {
          if (!recycle)
            pluginError(
              "PLUGIN_RECYCLE_UNAVAILABLE",
              "当前宿主暂未提供回收站服务"
            );
          await expected(args, id, false);
          await runtime.mutatePackage(
            id,
            async () => {
              await expected(args, id, false);
              await applicationPath(root, "plugins/" + id);
              signal.throwIfAborted();
              await recycle(
                {
                  path: target,
                  security: {
                    sandboxMode: "whitelist",
                    allowedDirectories: [target],
                    blackListRules: [],
                    approvalGranted: true,
                    maxFileSize: Number.MAX_SAFE_INTEGER,
                  },
                },
                signal
              );
            },
            signal
          );
        },
        async commitInstall(stage, target, manifest, revision, args, signal) {
          const id = manifest.id;
          pluginId(id);
          if (args.archiveRevision !== revision)
            pluginError(
              "PLUGIN_PACKAGE_CHANGED",
              "插件包已变化，请重新预检后安装"
            );
          await expected(args, id, true);
          await runtime.mutatePackage(
            id,
            async () => {
              signal.throwIfAborted();
              await expected(args, id, true);
              const relativeStage = path
                .relative(root, stage)
                .split(path.sep)
                .join("/");
              await applicationPath(root, relativeStage);
              await applicationPath(root, "plugins/" + id);
              const previous = await fs
                .lstat(target)
                .catch((e: NodeJS.ErrnoException) => {
                  if (e.code !== "ENOENT") throw e;
                  return undefined;
                });
              if (
                previous &&
                (!previous.isDirectory() || previous.isSymbolicLink())
              )
                pluginError(
                  "PLUGIN_PACKAGE_INVALID",
                  "插件安装目录需要修复，请检查目录后重试"
                );
              const backupRelative =
                "backend/plugins/package-backups/" + randomUUID();
              const backup = previous
                ? await applicationPath(root, backupRelative)
                : undefined;
              if (backup)
                await fs.mkdir(path.dirname(backup), { recursive: true });
              signal.throwIfAborted();
              if (backup) await fs.rename(target, backup);
              try {
                await fs.rename(stage, target);
              } catch (error) {
                if (backup) {
                  await applicationPath(root, backupRelative);
                  await applicationPath(root, "plugins/" + id);
                  await fs.rename(backup, target);
                }
                throw error;
              }
            },
            signal
          );
        },
      });
    },
    methods: [
      "preflight_plugin_package",
      "install_plugin_from_zip",
      "uninstall_plugin",
      "restart_plugin",
    ].map((name) => ({
      ...(name === "preflight_plugin_package"
        ? { kind: "query" as const }
        : {}),
      completionBound: true,
      timeoutMs: null,
      metadata: {
        name,
        agentCallable: false,
        parameters: [],
        returnType: "object",
      },
      summarizeRequest: () => null,
      async invoke(args, context) {
        assertArguments(args);
        const allowed =
          name === "preflight_plugin_package"
            ? ["zipPath"]
            : name === "uninstall_plugin" || name === "restart_plugin"
              ? ["id", "expectedRevision"]
              : ["id", "expectedRevision", "zipPath", "archiveRevision"];
        if (Object.keys(args).some((key) => !allowed.includes(key)))
          pluginError("INVALID_ARGUMENTS", "插件包操作参数无效");
        if (name !== "preflight_plugin_package") {
          pluginId(args.id);
          if (
            args.expectedRevision !== null &&
            (typeof args.expectedRevision !== "string" ||
              !/^[a-f0-9]{64}$/.test(args.expectedRevision))
          )
            pluginError("INVALID_ARGUMENTS", "请刷新插件列表后重试");
        }
        if (!packages)
          pluginError(
            "PLUGIN_PACKAGE_UNAVAILABLE",
            "插件包服务暂不可用，请重试"
          );
        if (name === "restart_plugin") {
          await expected(args, args.id as string, false, true);
          if (
            (await management.readStates()).enabledStates[args.id as string] ===
            false
          )
            pluginError("PLUGIN_DISABLED", "插件已停用，请先启用后重试");
          await runtime.mutatePackage(
            args.id as string,
            async () => {
              await expected(args, args.id as string, false, true);
            },
            context.signal
          );
          return null;
        }
        if (name === "uninstall_plugin")
          await expected(args, args.id as string, false);
        // The engine owns one queue; progress stays attached to the accepted task.
        try {
          const result = await packages.run(
            name,
            {
              ...args,
              ...(name === "uninstall_plugin" ? { pluginId: args.id } : {}),
            },
            context.signal,
            (_event, payload) => {
              const value = (payload as { progressPercentage?: number })
                .progressPercentage;
              if (typeof value === "number")
                context.reportProgress(
                  "正在准备插件文件",
                  Math.max(0, Math.min(1, value / 100))
                );
            }
          );
          if (name === "preflight_plugin_package") {
            const checked = result as {
              manifest: { id: string };
              archiveRevision: string;
            };
            const entry = (await management.readCatalog()).entries.find(
              (e) => e.id === checked.manifest.id
            );
            return {
              ...checked,
              expectedRevision: entry?.revision ?? null,
            } as JsonValue;
          }
          return (result ?? null) as JsonValue;
        } catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof ToolRuntimeError) throw error;
          pluginError(
            "PLUGIN_PACKAGE_FAILED",
            "插件包操作未完成，请检查 ZIP 内容、目录权限及运行文件后重试"
          );
        }
      },
    })),
    async dispose() {
      const owner = packages;
      packages = undefined;
      await owner?.shutdown();
    },
  };
}
