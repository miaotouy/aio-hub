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
import type { ToolCallContext } from "../tools/types";
import {
  bindValues,
  describeInput,
  fail,
  resolveApp,
  type HistoryEntry,
  type Snapshot,
  type StoredRun,
} from "./app";
import { localConnection } from "./connection";

export type ComfyPorts = {
  capturePage?: BackendDistilleryLocal["captureLocalPage"];
  assets: AssetManagementPort;
  readImage: MediaAgentPorts["readReferenceImage"];
};
type History = Record<string, HistoryEntry>;
export class ComfyClient {
  readonly port: number;
  constructor(
    private readonly target: ComfyConnection,
    private signal: AbortSignal
  ) {
    if (target.kind !== "local" || target.adapter !== "native")
      fail("远程连接当前仅支持连接测试，请选择本机连接处理工作流和图片");
    const { port } = target;
    if (
      !port ||
      localConnection(port, target.connectionId).apiBaseUrl !==
        target.apiBaseUrl
    )
      fail("本机连接地址无效，请恢复原连接或重新选择运行位置");
    this.port = port;
  }
  private async request(path: string, body?: BodyInit) {
    const response = await fetch(this.target.apiBaseUrl + path, {
      method: body ? "POST" : "GET",
      body,
      headers:
        typeof body === "string" ? { "Content-Type": "application/json" } : {},
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(30000)]),
      redirect: "error",
    }).catch(() => {
      this.signal.throwIfAborted();
      return fail(`无法连接本机 ${this.port} 端口，请恢复原 ComfyUI 服务`);
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403)
        fail(`请恢复原连接「${this.target.name}」的 ComfyUI 授权`);
      const error = (await response.json().catch(() => null)) as {
        error?: { message?: string; details?: string };
      } | null;
      fail(
        error?.error?.details ||
          error?.error?.message ||
          `ComfyUI 请求失败（${response.status}）`
      );
    }
    return response;
  }
  private async json<T>(path: string, body?: BodyInit): Promise<T> {
    const response = await this.request(path, body);
    return response
      .json()
      .catch(() => fail("服务返回格式异常，请检查 ComfyUI 端口")) as Promise<T>;
  }
  async recent(): Promise<AppCandidate[]> {
    const history = await this.json<History>("/history?max_items=50");
    return Object.entries(history)
      .reverse()
      .flatMap(([id, entry]) => {
        const data = entry.prompt?.[3];
        const app = data?.extra_pnginfo?.workflow?.extra?.linearData;
        if (!app || entry.status?.status_str !== "success") return [];
        let issue = "";
        let name = "图片应用";
        try {
          const { graph, outputs } = resolveApp(entry);
          const node = graph[outputs[0]];
          name = node._meta?.title || node.class_type;
        } catch (e) {
          issue = e instanceof Error ? e.message : "应用结构无法识别";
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
    if (entry?.status.status_str !== "success")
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
      editorConnectionId: this.target.connectionId,
      name,
      graph,
      targets,
      inputs,
      outputs,
    };
  }
  private async upload(assetId: string, readImage: ComfyPorts["readImage"]) {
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
    const saved = await this.json<{ name: string; subfolder: string }>(
      "/upload/image",
      form
    );
    if (!saved.name) fail("ComfyUI 未返回上传文件名");
    return [saved.subfolder, saved.name].filter(Boolean).join("/");
  }
  async submit(
    app: Snapshot,
    values: unknown,
    ports: ComfyPorts,
    context: ToolCallContext
  ) {
    const graph = bindValues(app, values);
    for (const [i, field] of app.inputs.entries()) {
      if (field.kind !== "image") continue;
      context.reportProgress("上传参考图");
      const { id, key } = app.targets[i];
      graph[id].inputs[key] = await this.upload(
        String(graph[id].inputs[key]),
        ports.readImage
      );
    }
    context.reportProgress("提交到 ComfyUI");
    const { prompt_id: id } = await this.json<{ prompt_id: string }>(
      "/prompt",
      JSON.stringify({ prompt: graph })
    );
    if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id))
      fail("ComfyUI 未返回有效任务编号，请检查队列");
    return id;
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
    if (entry.status.status_str !== "success") {
      const detail = entry.status.messages?.find(
        ([event]) => event === "execution_error"
      )?.[1].exception_message;
      fail(detail?.slice(0, 400) || "执行中止，请在 ComfyUI 检查任务记录");
    }
    context.reportProgress("保存到资产库", undefined, { runId, promptId });
    const results: string[] = [];
    for (const output of run.outputs) {
      for (const image of entry.outputs[output]?.images ?? []) {
        const params = new URLSearchParams({
          filename: image.filename,
          subfolder: image.subfolder || "",
          type: image.type,
        });
        const response = await this.request(`/view?${params}`);
        if (!response.headers.get("content-type")?.startsWith("image/"))
          fail("该应用返回了非图片结果，请在 ComfyUI 查看");
        const bytesBase64 = Buffer.from(await response.arrayBuffer()).toString(
          "base64"
        );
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
                source: run.appName,
                sourceModule: "comfyui",
              },
            },
          },
        })) as Asset;
        results.push(asset.id);
      }
    }
    if (!results.length)
      fail("所选输出没有生成图片，请检查 APP Builder 的输出节点");
    return results;
  }
}
