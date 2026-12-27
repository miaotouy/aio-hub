// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { setTimeout as delay } from "node:timers/promises";
import type { AssetManagementPort } from "../../background-runtime/host/asset-management";
import type { BackendDistilleryLocal } from "../web-distillery/local";
import type {
  AppCandidate,
  ComfyConnection,
} from "../../shared/runtime/comfyui";
import type { Asset } from "../../types/asset-management";
import type { MediaAgentPorts } from "../media-generation/tool";
import { dataObject } from "../storage/json-document";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import {
  bindValues,
  describeInput,
  fail,
  resolveApp,
  type HistoryEntry,
  type OutputImage,
  type Snapshot,
  type StoredRun,
} from "./app";
import { localConnection, refused } from "./connection";
import { ensureDesktop } from "./desktop";
import { preflight } from "./preflight";

export type ComfyPorts = {
  capturePage?: BackendDistilleryLocal["captureLocalPage"];
  assets: AssetManagementPort;
  onAsset?(asset: Asset): void;
  readImage: MediaAgentPorts["readReferenceImage"];
};
type History = Record<string, HistoryEntry>;
const uncertainSubmission =
  "提交结果不明，请先检查原连接的 ComfyUI 队列和历史记录，避免重复提交";

export class ComfyClient {
  readonly port: number | undefined;
  constructor(
    private readonly target: ComfyConnection,
    private readonly signal: AbortSignal,
    private readonly headers: Record<string, string> = {}
  ) {
    if (target.adapter !== "native") fail("请选择标准 ComfyUI API 连接");
    if (target.kind !== "local") return;
    const { port } = target;
    if (
      !port ||
      localConnection(port, target.connectionId).apiBaseUrl !==
        target.apiBaseUrl
    )
      fail("本机连接地址无效，请恢复原连接或重新选择运行位置");
    this.port = port;
  }
  private requestFailed(path: string, message: string): never {
    if (path === "/prompt") fail(uncertainSubmission);
    this.signal.throwIfAborted();
    fail(message);
  }
  private async request(path: string, body?: BodyInit) {
    this.signal.throwIfAborted();
    let response: Response;
    try {
      response = await fetch(this.target.apiBaseUrl + path, {
        method: body ? "POST" : "GET",
        body,
        headers:
          typeof body === "string"
            ? { ...this.headers, "Content-Type": "application/json" }
            : this.headers,
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(30000)]),
        credentials: "omit",
        redirect: "error",
      });
    } catch (error) {
      if (this.port && refused(error)) {
        this.signal.throwIfAborted();
        if (
          !this.target.desktopStartupSeconds &&
          (path === "/prompt" || path === "/upload/image")
        )
          fail(
            `本机 ${this.port} 未连接，工作流尚未提交。请启动 ComfyUI 或在「管理连接」中配置自动启动`
          );
        fail(`本机 ${this.port} 未连接，请启动对应的 ComfyUI 实例并核对端口`);
      }
      return this.requestFailed(
        path,
        `无法连接「${this.target.name}」，请检查原服务和 API 基址`
      );
    }
    if (!response.ok) {
      // Proxies and custom nodes can echo the prompt or request headers in errors.
      await response.body?.cancel().catch(() => {});
      const { status } = response;
      if (status === 401 || status === 403)
        fail(`请恢复原连接「${this.target.name}」的 ComfyUI 授权`);
      if (status >= 400 && status < 500 && status !== 408)
        fail(`ComfyUI 拒绝了请求（HTTP ${status}），请检查 API 基址和请求参数`);
      return this.requestFailed(
        path,
        `ComfyUI 请求失败（HTTP ${status}），请检查原服务`
      );
    }
    return response;
  }
  private async json<T>(path: string, body?: BodyInit): Promise<T> {
    const response = await this.request(path, body);
    const value: unknown = await response.json().catch(() => null);
    if (!dataObject(value))
      return this.requestFailed(
        path,
        "服务返回格式异常，请检查 ComfyUI API 基址和授权"
      );
    return value as T;
  }
  async recent(): Promise<AppCandidate[]> {
    const history = await this.json<History>("/history?max_items=50");
    return Object.entries(history)
      .reverse()
      .flatMap(([id, entry]) => {
        const data = entry?.prompt?.[3];
        const app = data?.extra_pnginfo?.workflow?.extra?.linearData;
        if (!app || entry.status?.status_str !== "success") return [];
        let issue = "";
        let name = "图片应用";
        try {
          const { graph, outputs } = resolveApp(entry);
          const node = graph[outputs[0]];
          name = node._meta?.title || node.class_type;
        } catch (e) {
          issue =
            e instanceof ToolRuntimeError ? e.message : "应用结构无法识别";
        }
        return [
          {
            id,
            name,
            created: data.create_time ?? 0,
            count: app.inputs?.length ?? 0,
            issue,
          },
        ];
      });
  }
  private async history(id: string) {
    if (!/^[\w-]{1,128}$/.test(id)) fail("无效的 ComfyUI 任务编号");
    return (await this.json<History>(`/history/${id}`))[id];
  }
  async capture(id: string, name: string): Promise<Snapshot> {
    const entry = await this.history(id);
    if (entry?.status?.status_str !== "success")
      fail("运行记录已失效，请在 ComfyUI 重新运行");
    const app = await this.snapshot(name, resolveApp(entry));
    app.history = { connectionId: this.target.connectionId, promptId: id };
    return app;
  }
  async snapshot(
    name: string,
    { graph, targets, outputs }: ReturnType<typeof resolveApp>
  ): Promise<Snapshot> {
    const definitions = new Map<string, Record<string, unknown>>();
    const inputs = [];
    for (const { id, key } of targets) {
      const node = graph[id];
      const type = node.class_type;
      if (!definitions.has(type)) {
        const info = await this.json<
          Record<
            string,
            {
              input: {
                required?: Record<string, unknown>;
                optional?: Record<string, unknown>;
              };
            }
          >
        >(`/object_info/${encodeURIComponent(type)}`);
        const fields = info[type]?.input;
        definitions.set(type, { ...fields?.required, ...fields?.optional });
      }
      inputs.push(describeInput(node, key, definitions.get(type)?.[key]));
    }
    return {
      appId: crypto.randomUUID(),
      defaultConnectionId: this.target.connectionId,
      sourceApiBaseUrl: this.target.apiBaseUrl,
      editorConnectionId: this.target.connectionId,
      name,
      graph,
      targets,
      inputs,
      outputs,
    };
  }
  async upload(assetId: string, readImage: ComfyPorts["readImage"]) {
    const image = await readImage(assetId, this.signal);
    if (!image?.b64 || !image.mimeType) fail("输入图片无法读取，请重新选择");
    const form = new FormData();
    const bytes = Buffer.from(
      image.b64.slice(image.b64.indexOf(",") + 1),
      "base64"
    );
    form.append(
      "image",
      new Blob([bytes], { type: image.mimeType }),
      `aio-${crypto.randomUUID()}.${image.mimeType.split("/")[1]}`
    );
    form.append("subfolder", "aiohub");
    const saved = await this.json<{ name: string; subfolder?: string }>(
      "/upload/image",
      form
    );
    if (
      typeof saved.name !== "string" ||
      !saved.name ||
      (saved.subfolder != null && typeof saved.subfolder !== "string")
    )
      fail("ComfyUI 未返回有效的上传文件名");
    return [saved.subfolder, saved.name].filter(Boolean).join("/");
  }
  async submit(
    app: Snapshot,
    values: unknown,
    ports: ComfyPorts,
    context: ToolCallContext,
    runId?: string,
    beforeTransfer?: () => Promise<void>
  ) {
    const receipt = runId ? { runId } : undefined;
    context.reportProgress("检查工作流输入", undefined, receipt);
    const graph = bindValues(app, values);
    if (this.port && this.target.desktopStartupSeconds) {
      await ensureDesktop(
        this.port,
        this.target.desktopStartupSeconds,
        this.signal,
        () =>
          context.reportProgress(
            `正在等待 Comfy Desktop 启动本机 ${this.port}`,
            undefined,
            receipt
          )
      );
    }
    await preflight(app, graph, this.target, (type) =>
      this.json(`/object_info/${encodeURIComponent(type)}`)
    );
    await beforeTransfer?.();
    for (const [i, field] of app.inputs.entries()) {
      if (field.kind !== "image") continue;
      context.reportProgress("上传参考图", undefined, receipt);
      const { id, key } = app.targets[i];
      graph[id].inputs[key] = await this.upload(
        String(graph[id].inputs[key]),
        ports.readImage
      );
    }
    context.reportProgress("提交到 ComfyUI", undefined, receipt);
    const { prompt_id: id } = await this.json<{ prompt_id: string }>(
      "/prompt",
      JSON.stringify({ prompt: graph })
    );
    if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id))
      fail(uncertainSubmission);
    return id;
  }
  async editorOutputs(promptId: string, clientId: string) {
    const entry = await this.history(promptId);
    if (!entry)
      fail("还没有这次运行的记录，请在任务完成后刷新，或检查服务端历史");
    if (
      entry.prompt?.[1] !== promptId ||
      !clientId ||
      entry.prompt[3]?.client_id !== clientId
    )
      fail("无法确认任务来自当前编辑器，请核对编辑器与 API 是否指向同一服务");
    if (entry.status?.status_str !== "success")
      fail("这次运行未成功，请在编辑器中检查任务");
    const images: OutputImage[] = [];
    const outputs: string[] = [];
    for (const [id, output] of Object.entries(entry.outputs ?? {})) {
      if (!Array.isArray(output?.images)) continue;
      const files = output.images.filter(
        (image) =>
          (image?.type === "output" || image?.type === "temp") &&
          typeof image.filename === "string" &&
          image.filename &&
          (image.subfolder == null || typeof image.subfolder === "string")
      );
      if (!files.length) continue;
      outputs.push(id);
      images.push(...files);
    }
    if (!images.length)
      fail("这次运行没有可收录的图片，请检查保存图像或预览图像节点");
    return { outputs, images };
  }
  async collect(
    run: StoredRun,
    ports: ComfyPorts,
    context: ToolCallContext,
    wait: boolean
  ) {
    const { runId, promptId } = run;
    context.reportProgress("等待 ComfyUI 处理", undefined, { runId, promptId });
    let entry: HistoryEntry | undefined;
    while (!(entry = await this.history(promptId))) {
      if (!wait)
        fail(
          `原连接「${this.target.name}」暂无该任务记录，请确认服务已恢复，任务完成后再重取`
        );
      await delay(1000, undefined, { signal: this.signal });
    }
    if (entry.status?.status_str !== "success")
      fail("执行中止，请在原连接的 ComfyUI 中检查任务记录");
    context.reportProgress("保存到资产库", undefined, { runId, promptId });
    const images = run.outputs.flatMap(
      (output) => entry.outputs?.[output]?.images ?? []
    );
    if (!images.length)
      fail("所选输出没有生成图片，请检查 APP Builder 的输出节点");
    return this.saveImages(images, run.appName, ports);
  }
  async saveImages(images: OutputImage[], source: string, ports: ComfyPorts) {
    const results: string[] = [];
    for (const image of images) {
      const params = new URLSearchParams({
        filename: image.filename,
        subfolder: image.subfolder || "",
        type: image.type,
      });
      const response = await this.request(`/view?${params}`);
      if (!response.headers.get("content-type")?.startsWith("image/"))
        fail("服务返回了非图片结果，请在 ComfyUI 查看");
      const bytes = await response.arrayBuffer().catch(() => {
        this.signal.throwIfAborted();
        return fail("图片下载中断，请从原任务重取结果");
      });
      const bytesBase64 = Buffer.from(bytes).toString("base64");
      this.signal.throwIfAborted();
      const asset = (await ports.assets({
        command: "import_asset_from_bytes",
        args: {
          bytesBase64,
          originalName: image.filename,
          options: {
            generateThumbnail: true,
            origin: {
              type: "generated",
              source,
              sourceModule: "comfyui",
            },
          },
        },
      })) as Asset;
      ports.onAsset?.(asset);
      results.push(asset.id);
    }
    return results;
  }
}
