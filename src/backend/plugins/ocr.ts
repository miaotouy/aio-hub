// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { PluginOcrEngineContribution } from "../../services/plugin-types";
import {
  PLUGIN_OCR_TOOL_ID,
  createPendingResults,
  mapPluginResults,
  mergePluginResults,
  replaceUnfinishedResults,
  jsonData,
  type PluginOcrBatchResult,
  type OcrImageInput,
} from "../../shared/runtime/plugin-ocr";
import type { ToolArguments } from "../../shared/runtime/tools";
import {
  assertArguments,
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolService,
  type ToolCallContext,
} from "../tools/types";
import { BackendToolRegistry } from "../tools/registry";
import { PluginManagement } from "./management";
import { BackendPluginRuntime } from "./runtime";
import { pluginError, pluginId } from "./catalog";
export function createPluginOcrTool(
  management: PluginManagement,
  runtime: BackendPluginRuntime,
  registry: BackendToolRegistry
): ToolService {
  async function target(args: ToolArguments, context: ToolCallContext) {
    pluginId(args.pluginId);
    if (typeof args.contributionId !== "string" || !args.contributionId)
      pluginError("PLUGIN_OCR_CONTRIBUTION_INVALID", "请选择 OCR 插件引擎");
    await runtime.refresh();
    context.signal.throwIfAborted();
    const entry = await management.catalog.get(args.pluginId);
    const contribution = (entry.manifest.contributions ?? [])
      .filter((c): c is PluginOcrEngineContribution => c.type === "ocr-engine")
      .find(
        (c, i) =>
          (c.id || c.method || `ocr-engine-${i + 1}`) === args.contributionId
      );
    if (
      !contribution ||
      !entry.manifest.methods?.some((m) => m.name === contribution.method)
    )
      pluginError(
        "PLUGIN_OCR_CONTRIBUTION_INVALID",
        "OCR 引擎贡献已变化，请重新选择引擎"
      );
    await registry.describe(entry.id, context.signal, context.taskId);
    const call = (
      method: string,
      values: ToolArguments,
      progress = context.reportProgress
    ) =>
      registry.execute(entry.id, method, values, {
        ...context,
        settings: {},
        reportProgress: progress,
      });
    const startup = entry.manifest.sidecar?.startupMethod;
    const declaration = entry.manifest.methods?.find((m) => m.name === startup);
    if (startup && declaration) {
      const params = entry.manifest.sidecar?.startupParams ?? {};
      const options =
        params.options &&
        typeof params.options === "object" &&
        !Array.isArray(params.options)
          ? params.options
          : {};
      const response = await call(
        startup,
        jsonData({
          ...params,
          ...(declaration.parameters.some((p) => p.name === "options")
            ? {
                options: {
                  ...options,
                  ...(args.modelProfile
                    ? { modelProfile: args.modelProfile }
                    : {}),
                  ...(args.language ? { language: args.language } : {}),
                },
              }
            : {}),
        }) as ToolArguments
      );
      if (
        response &&
        typeof response === "object" &&
        !Array.isArray(response) &&
        response.ready === false
      )
        pluginError(
          "PLUGIN_OCR_NOT_READY",
          "OCR 插件启动检查未通过，请检查模型文件与插件配置"
        );
    }
    return { contribution, call };
  }
  return {
    id: PLUGIN_OCR_TOOL_ID,
    name: "插件 OCR",
    description: "OCR 插件识别与作业管理",
    methods: ["list", "check", "recognize"].map((name) => ({
      ...(name !== "recognize" ? { kind: "query" as const } : {}),
      completionBound: true,
      timeoutPolicy: "domain" as const,
      summarizeRequest: () => null,
      metadata: {
        name,
        agentCallable: false,
        returnType: "object",
        parameters:
          name === "list"
            ? []
            : [
                { name: "pluginId", type: "string", required: true },
                { name: "contributionId", type: "string", required: true },
                ...(name === "recognize"
                  ? [{ name: "images", type: "array", required: true }]
                  : []),
                { name: "modelProfile", type: "string", required: false },
                { name: "language", type: "string", required: false },
              ],
      },
      async invoke(args, context) {
        assertArguments(args);
        if (name === "list") {
          if (Object.keys(args).length)
            pluginError("INVALID_ARGUMENTS", "OCR 引擎目录参数无效");
          await runtime.refresh();
          context.signal.throwIfAborted();
          const states = new Map(
            runtime.snapshot().entries.map((s) => [s.id, s])
          );
          const catalog = await management.readCatalog();
          return jsonData(
            catalog.entries.flatMap((entry) =>
              (entry.manifest.contributions ?? [])
                .filter(
                  (c): c is PluginOcrEngineContribution =>
                    c.type === "ocr-engine" && typeof c.method === "string"
                )
                .map((c, i) => {
                  const state = states.get(entry.id),
                    id = c.id || c.method || `ocr-engine-${i + 1}`;
                  return {
                    id: `${entry.id}:${id}`,
                    contributionId: id,
                    pluginId: entry.id,
                    pluginName: entry.manifest.name,
                    name: `${c.name || entry.manifest.name} (插件)${entry.devMode ? " [Dev]" : ""}`,
                    description: c.description,
                    method: c.method,
                    modelProfiles: c.modelProfiles ?? [],
                    defaultModelProfile: c.defaultModelProfile,
                    languages: c.languages ?? [],
                    defaultLanguage: c.defaultLanguage,
                    capabilities: c.capabilities,
                    enabled:
                      !!state?.enabled &&
                      ["starting", "running", "stopped"].includes(state.status),
                    broken: state?.status === "failed",
                    failureReason: state?.error,
                    devMode: entry.devMode,
                  };
                })
            )
          );
        }
        if (
          Object.keys(args).some(
            (key) =>
              ![
                "pluginId",
                "contributionId",
                "images",
                "modelProfile",
                "language",
              ].includes(key)
          )
        )
          pluginError("INVALID_ARGUMENTS", "OCR 调用参数无效");
        if (name === "check") {
          await target(args, context);
          return { ready: true };
        }
        if (!Array.isArray(args.images) || args.images.length > 4096)
          pluginError("INVALID_ARGUMENTS", "OCR 单次最多识别 4096 张图片");
        const images = args.images as unknown as OcrImageInput[];
        const identities = new Set<string>();
        for (const image of images) {
          assertArguments(image);
          if (
            typeof image.id !== "string" ||
            !image.id ||
            (image.groupId !== undefined &&
              typeof image.groupId !== "string") ||
            !Number.isFinite(image.width) ||
            image.width <= 0 ||
            !Number.isFinite(image.height) ||
            image.height <= 0 ||
            (typeof image.path !== "string" &&
              typeof image.dataUrl !== "string")
          )
            pluginError("INVALID_ARGUMENTS", "OCR 图片信息无效");
          const key = JSON.stringify([image.groupId ?? image.id, image.id]);
          if (identities.has(key))
            pluginError("INVALID_ARGUMENTS", "OCR 图片标识重复");
          identities.add(key);
        }
        let results = createPendingResults(images);
        const report = () =>
          context.reportProgress(
            "正在识别图片",
            images.length
              ? results.filter(
                  (r) => r.status === "success" || r.status === "error"
                ).length / images.length
              : 1,
            jsonData(results)
          );
        try {
          const { contribution, call } = await target(args, context);
          results = results.map((r) => ({
            ...r,
            status: "processing" as const,
          }));
          report();
          const caps = contribution.capabilities;
          const batchSize =
            caps?.batchMode === "plugin"
              ? Math.max(1, images.length)
              : Math.min(
                  32,
                  Math.max(
                    1,
                    Math.floor(
                      Number.isFinite(caps?.maxBatchSize) &&
                        Number(caps?.maxBatchSize) > 0
                        ? Number(caps?.maxBatchSize)
                        : 8
                    )
                  )
                );
          for (let offset = 0; offset < images.length; offset += batchSize) {
            context.signal.throwIfAborted();
            const batch = images.slice(offset, offset + batchSize);
            const progress: ToolCallContext["reportProgress"] = (
              _message,
              _value,
              data
            ) => {
              if (
                context.signal.aborted ||
                !data ||
                typeof data !== "object" ||
                Array.isArray(data) ||
                !Array.isArray(data.results)
              )
                return;
              results = mergePluginResults(
                results,
                images,
                data.results as NonNullable<PluginOcrBatchResult["results"]>
              );
              report();
            };
            const response = await call(
              contribution.method,
              jsonData({
                ...(caps?.executionMode === "job"
                  ? { jobId: randomUUID() }
                  : {}),
                streamId: randomUUID(),
                images: batch.map((image) => ({
                  blockId: image.id,
                  imageId: image.groupId ?? image.id,
                  path: image.path,
                  dataUrl: image.path ? undefined : image.dataUrl,
                  width: image.width,
                  height: image.height,
                  metadata: image.metadata,
                })),
                options: {
                  modelProfile: args.modelProfile,
                  language: args.language,
                },
              }) as ToolArguments,
              progress
            );
            if (
              !response ||
              typeof response !== "object" ||
              Array.isArray(response) ||
              !Array.isArray(response.results)
            )
              pluginError(
                "PLUGIN_OCR_RESULT_INVALID",
                "OCR 插件返回结果缺少 results 数组"
              );
            const mapped = mapPluginResults(
              batch,
              response.results as NonNullable<PluginOcrBatchResult["results"]>
            );
            results = [...results];
            mapped.forEach((value, index) => {
              results[offset + index] = value;
            });
            report();
          }
          return jsonData(results);
        } catch (error) {
          const message =
            error instanceof ToolRuntimeError
              ? error.message
              : "OCR 插件识别失败，请检查运行状态后重试";
          const cancelled =
            context.signal.aborted ||
            (error instanceof ToolRuntimeError &&
              error.code === "PLUGIN_JOB_CANCELLED");
          const partial =
            error instanceof ToolRuntimeError ? error.details : undefined;
          if (
            partial &&
            typeof partial === "object" &&
            !Array.isArray(partial) &&
            Array.isArray(partial.results)
          )
            results = mergePluginResults(
              results,
              images,
              partial.results as NonNullable<PluginOcrBatchResult["results"]>
            );
          results = replaceUnfinishedResults(
            results,
            cancelled ? "cancelled" : "error",
            message
          );
          const ErrorClass =
            error instanceof ToolRecoveryError
              ? ToolRecoveryError
              : ToolRuntimeError;
          throw new ErrorClass(
            error instanceof ToolRuntimeError
              ? error.code
              : "PLUGIN_OCR_FAILED",
            message,
            jsonData(results)
          );
        }
      },
    })),
  };
}
