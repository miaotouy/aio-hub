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

import {
  getToolResultContent,
  stringifyToolResult,
} from "../../utils/toolResult";
import type { VcpToolCommand } from "./tools";
import {
  createToolTextBudget,
  encodedMediaBytes,
  exceedsInlineMediaBudget,
  toolMediaSizeNotice,
} from "../chat/request-budget";
import type { ToolLogger } from "../../backend/tools/types";
import type {
  VcpToolManifest,
  VcpNodeMetadata,
  ExecuteToolRequest,
  ToolResultResponse,
  ReportIpData,
  VcpManifestsResponse,
  VcpToolExecutionResult,
  VcpToolApprovalRequest,
} from "./distributed";
import type {
  ToolMethodResult,
  ToolResultWithLocalMedia,
  ToolResultContent,
} from "../../services/types";
import type {
  FileTransferCommand,
  ExternalFileTransferResult,
} from "../file-operator/transfers";
export interface VcpNodePorts {
  logger: ToolLogger;
  execute(
    command: VcpToolCommand,
    observer: { signal: AbortSignal; callbackToken?: string }
  ): Promise<unknown>;
  readFile(
    command: FileTransferCommand,
    observer: { signal?: AbortSignal }
  ): Promise<ExternalFileTransferResult>;
  approve(
    request: VcpToolApprovalRequest,
    signal: AbortSignal
  ): Promise<boolean>;
  cancelApprovals?(): void;
  manifests?(
    requestId: string,
    plugins: VcpManifestsResponse["plugins"],
    features?: string[]
  ): void;
  result?(requestId: string, response: VcpToolExecutionResult): void;
  status?(data: unknown): void;
}
const DISTRIBUTED_TOOL_TIMEOUT_MS = 115_000;

interface NormalizedExecuteToolRequest {
  requestId: string;
  toolName: string;
  toolArgs: Record<string, any>;
  callbackToken?: string;
}

function pickString(source: Record<string, any>, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function parseToolArgs(value: unknown): Record<string, any> | null {
  if (!value) return null;
  if (typeof value === "object") return { ...(value as Record<string, any>) };
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? { ...(parsed as Record<string, any>) }
      : null;
  } catch {
    return null;
  }
}

function normalizeExecuteToolRequest(
  request: ExecuteToolRequest | Record<string, any>
): NormalizedExecuteToolRequest {
  const source = (request || {}) as Record<string, any>;
  const data =
    source.data && typeof source.data === "object"
      ? (source.data as Record<string, any>)
      : source;
  const toolArgs =
    parseToolArgs(
      data.toolArgs ||
        data.tool_args ||
        data.args ||
        data.arguments ||
        data.params
    ) || stripTransportFields(data);

  return {
    requestId: pickString(data, ["requestId", "request_id", "id"]),
    toolName: pickString(data, ["toolName", "tool_name", "name"]),
    toolArgs,
    callbackToken:
      typeof data.aioCallbackToken === "string"
        ? data.aioCallbackToken
        : undefined,
  };
}

function stripTransportFields(
  source: Record<string, any>
): Record<string, any> {
  const {
    requestId: _requestId,
    request_id: _request_id,
    id: _id,
    toolName: _toolName,
    tool_name: _tool_name,
    name: _name,
    aioCallbackToken: _aioCallbackToken,
    ...args
  } = source;
  return args;
}

function resolveCommandName(args: Record<string, any>): string {
  return pickString(args, [
    "command",
    "commandName",
    "command_name",
    "toolCommand",
    "tool_command",
  ]);
}

/**
 * 将 VCP 批量调用参数（command1/path1, command2/path2, ...）拆分成
 * 与单次调用相同形状的参数对象。非索引参数会作为公共参数复制到每一项。
 */
function splitIndexedToolArgs(
  args: Record<string, any>
): Record<string, any>[] | null {
  const indices = Object.keys(args)
    .map((key) => key.match(/^command(\d+)$/)?.[1])
    .filter((index): index is string => Boolean(index))
    .sort((a, b) => Number(a) - Number(b));

  if (indices.length === 0) return null;
  if (indices.length > 64)
    throw new Error("VCP 批次过大，请拆分为每批最多 64 条命令");

  const commonArgs: Record<string, any> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!/^.+\d+$/.test(key)) {
      commonArgs[key] = value;
    }
  }

  return indices.map((index) => {
    const groupArgs: Record<string, any> = { ...commonArgs };
    const suffix = new RegExp(`^(.+?)${index}$`);

    for (const [key, value] of Object.entries(args)) {
      const match = key.match(suffix);
      if (match) groupArgs[match[1]] = value;
    }

    return groupArgs;
  });
}

function stripProtocolArgs(args: Record<string, any>): Record<string, any> {
  const cleanArgs: Record<string, any> = {};
  for (const [key, value] of Object.entries(args)) {
    if (
      key === "command" ||
      key === "commandName" ||
      key === "command_name" ||
      key === "toolCommand" ||
      key === "tool_command" ||
      /^command\d+$/.test(key)
    ) {
      continue;
    }
    cleanArgs[key] = value;
  }
  return cleanArgs;
}

async function withDistributedTimeout<T>(
  promise: Promise<T>,
  label: string,
  onTimeout?: () => void
): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`${label} 分布式调用等待超时，请重试`));
    }, DISTRIBUTED_TOOL_TIMEOUT_MS);

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

export class VcpNodeProtocol {
  private readonly fingerprints = new Map<string, string>();
  private readonly inFlightControllers = new Map<string, AbortController>();

  constructor(
    private sendJson: (data: any) => void,
    private readonly serverId: string,
    private readonly ports: VcpNodePorts
  ) {}

  /**
   * Best-effort cancellation for the optional distributed cancel_tool frame.
   */
  public handleCancelTool(requestId: string): boolean {
    const controller = this.inFlightControllers.get(requestId);
    if (!controller || controller.signal.aborted) return false;

    controller.abort();
    this.ports.logger.info("Cancelled in-flight distributed tool", {
      requestId,
    });
    return true;
  }

  /**
   * A disconnected node can no longer receive server-side cancellation frames.
   * Abort every execution started by this WebSocket locally instead.
   */
  public abortAllInFlight(): void {
    this.ports.cancelApprovals?.();
    for (const [requestId, controller] of this.inFlightControllers) {
      if (!controller.signal.aborted) {
        controller.abort();
        this.ports.logger.info(
          "Cancelled in-flight distributed tool after disconnect",
          {
            requestId,
          }
        );
      }
    }
  }

  /**
   * AIO -> VCP: 工具注册 (register_tools)
   */
  public sendRegisterTools(
    serverName: string,
    tools: VcpToolManifest[],
    nodeMetadata?: VcpNodeMetadata
  ) {
    this.ports.logger.info(
      `Registering ${tools.length} tools to VCP from ${serverName}`
    );
    this.sendJson({
      type: "register_tools",
      data: {
        serverName,
        tools,
        ...(nodeMetadata ? { nodeMetadata } : {}),
        capabilities: {
          cancelTool: true,
          aioAgentCallback: true,
        },
      },
    });
  }

  /**
   * AIO -> VCP: IP 上报 (report_ip)
   */
  public sendReportIp(data: ReportIpData) {
    this.sendJson({
      type: "report_ip",
      data,
    });
  }

  /**
   * AIO -> VCP: 执行结果 (tool_result)
   */
  public sendToolResult(response: ToolResultResponse) {
    this.sendJson({
      type: "tool_result",
      data: {
        ...response,
        request_id: response.requestId,
      },
    });
  }

  /**
   * VCP -> AIO: 处理工具调用批准请求
   */
  public async handleToolApprovalRequest(
    data: VcpToolApprovalRequest
  ): Promise<void> {
    if (
      !data ||
      typeof data.requestId !== "string" ||
      !data.requestId ||
      data.requestId.length > 256
    )
      return;
    const id = "approval:" + data.requestId;
    if (this.inFlightControllers.has(id)) return;
    if (this.inFlightControllers.size >= 64) {
      this.sendToolApprovalResponse(data.requestId, false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(Error("VCP 审批等待超时")),
      DISTRIBUTED_TOOL_TIMEOUT_MS
    );
    this.inFlightControllers.set(id, controller);
    try {
      const approved = await this.ports.approve(data, controller.signal);
      controller.signal.throwIfAborted();
      this.sendToolApprovalResponse(data.requestId, approved);
    } catch {
      if (!controller.signal.aborted)
        this.sendToolApprovalResponse(data.requestId, false);
    } finally {
      clearTimeout(timer);
      this.inFlightControllers.delete(id);
    }
  }

  /**
   * AIO -> VCP: 发送工具调用批准响应
   */
  public sendToolApprovalResponse(requestId: string, approved: boolean): void {
    this.ports.logger.info(
      `Sending tool approval response to VCP: ${requestId}`,
      {
        approved,
      }
    );
    this.sendJson({
      type: "tool_approval_response",
      data: { requestId, approved },
    });
  }

  /**
   * VCP -> AIO: 清单响应 (vcp_manifest_response)
   */
  public handleVcpManifestsResponse(response: VcpManifestsResponse) {
    const requestId = (response as any).requestId; // 假设后端回传了 requestId
    this.ports.manifests?.(requestId, response.plugins, response.features);
  }

  /**
   * VCP -> AIO: 远程工具执行结果 (vcp_tool_result)
   */
  public handleVcpToolResult(response: VcpToolExecutionResult) {
    this.ports.result?.(response.requestId, response);
  }

  /**
   * VCP -> AIO: 远程工具执行状态 (vcp_tool_status)
   */
  public handleVcpToolStatus(data: any) {
    this.ports.status?.(data);
  }

  private async executeRegisteredTool(
    rawToolId: string,
    toolArgs: Record<string, any>,
    requestId: string,
    signal: AbortSignal,
    onTimeout: () => void,
    callbackToken?: string
  ): Promise<any> {
    const rawMethodName = resolveCommandName(toolArgs);
    if (!rawToolId || !rawMethodName) {
      throw new Error(
        `Invalid tool call: toolName="${rawToolId}", command="${rawMethodName}". ` +
          `VCP protocol requires toolArgs.command to be provided.`
      );
    }

    return await withDistributedTimeout(
      (async () => {
        const value = await this.ports.execute(
          {
            toolId: rawToolId,
            method: rawMethodName,
            args: stripProtocolArgs(toolArgs),
            source: { serverId: this.serverId, requestId },
          },
          { signal, callbackToken }
        );
        return this.prepareDistributedToolResult(value, requestId, signal);
      })(),
      `${rawToolId}.${rawMethodName}`,
      onTimeout
    );
  }

  /** 将本机路径引用转换为 VCP 服务端可直接送入模型的媒体内容。 */
  private async prepareDistributedToolResult(
    value: unknown,
    requestId: string,
    signal: AbortSignal
  ): Promise<Record<string, unknown> & { content: ToolResultContent[] }> {
    signal.throwIfAborted();
    const structured =
      value !== null &&
      typeof value === "object" &&
      "executionMetadata" in value &&
      "result" in value
        ? (value as ToolMethodResult)
        : undefined;
    const resultData = structured ? structured.result : value;
    const objectResult: Record<string, unknown> & ToolResultWithLocalMedia =
      resultData !== null &&
      typeof resultData === "object" &&
      !Array.isArray(resultData)
        ? (resultData as Record<string, unknown> & ToolResultWithLocalMedia)
        : { result: resultData };
    const media = structured?.localMedia ?? objectResult.localMedia;
    const { localMedia: _localMedia, ...textResult } = objectResult;
    const authoredContent = getToolResultContent(resultData);
    let content: ToolResultContent[] = [
      ...(authoredContent ?? [
        {
          type: "text" as const,
          text: stringifyToolResult(
            resultData !== null &&
              typeof resultData === "object" &&
              !Array.isArray(resultData)
              ? textResult
              : resultData
          ),
        },
      ]),
    ];
    const fitText = createToolTextBudget();
    let clipped = false;
    let mediaBytes = 0;
    const mediaFits = (size: number, optionalName?: string) => {
      if (!exceedsInlineMediaBudget(size, mediaBytes)) return true;
      if (optionalName === undefined)
        throw new Error("工具媒体超出内联大小限制，请改用压缩后的文件或片段。");
      const note = fitText(toolMediaSizeNotice(optionalName));
      if (note) content.push({ type: "text", text: note });
      return false;
    };
    content = content.map((part) => {
      if (part.type === "text") {
        const text =
          fitText(part.text) || (part.text ? "[工具输出已达上限]" : "");
        if (text !== part.text) clipped = true;
        return text === part.text ? part : { ...part, text };
      }
      if (part.image_url.url.startsWith("data:")) {
        const size = part.image_url.url.length;
        mediaFits(size);
        mediaBytes += size;
      }
      return part;
    });
    for (const reference of media ?? []) {
      if (reference.agentImageResult === "receipt") continue;
      const optionalName = reference.assetPath ? reference.name : undefined;
      if (
        typeof reference.size === "number" &&
        !mediaFits(encodedMediaBytes(reference.size), optionalName)
      )
        continue;
      // 外传独立检查当前规则并审批，消息引用中的本地授权仅供本地发送管道使用。
      const file = await this.readExternalFile(
        requestId,
        reference.path,
        signal
      );
      if (!/^(image|audio|video)\//.test(file.mimeType)) {
        throw new Error(
          `本地媒体文件类型已变化，请重新调用 read_file: ${reference.path}`
        );
      }
      if (!mediaFits(file.fileData.length, optionalName)) continue;
      mediaBytes += file.fileData.length;
      // VCP 的 ImageProcessor 使用 image_url 中的 MIME 区分图片、音频和视频。
      content.push({
        type: "image_url",
        image_url: {
          url: `data:${file.mimeType};base64,${file.fileData}`,
        },
      });
    }
    // VCP prioritizes data.content over top-level content. Authored output is the
    // transport payload; domain data stays in the tool and its audit records.
    if (clipped) return { content };
    const { data: _domainData, ...presentedResult } = textResult;
    return { ...(authoredContent ? presentedResult : textResult), content };
  }

  /**
   * VCP -> AIO: 执行请求 (execute_tool)
   */
  public async handleExecuteTool(request: ExecuteToolRequest | any) {
    const { requestId, toolName, toolArgs, callbackToken } =
      normalizeExecuteToolRequest(request);
    this.ports.logger.info(`Executing tool: ${toolName}`, { requestId });

    if (
      !requestId ||
      requestId.length > 256 ||
      !toolName ||
      toolName.length > 256
    ) {
      this.sendToolResult({
        requestId,
        status: "error",
        error: "VCP 工具请求身份无效",
      });
      return;
    }
    const fingerprint = JSON.stringify([toolName, toolArgs, callbackToken]);
    if (this.inFlightControllers.has(requestId)) {
      if (this.fingerprints.get(requestId) !== fingerprint)
        this.sendToolResult({
          requestId,
          status: "error",
          error: "相同请求身份已用于其他参数",
        });
      return;
    }
    if (this.inFlightControllers.size >= 64) {
      this.sendToolResult({
        requestId,
        status: "error",
        error: "VCP 在途请求过多，请稍后重试",
      });
      return;
    }
    const abortController = new AbortController();
    this.fingerprints.set(requestId, fingerprint);
    const lifetime = setTimeout(
      () => abortController.abort(Error("VCP 分布式调用等待超时")),
      DISTRIBUTED_TOOL_TIMEOUT_MS
    );
    this.inFlightControllers.set(requestId, abortController);

    try {
      // 0. 特殊处理内置工具：internal_request_file
      if (toolName === "internal_request_file") {
        await this.handleInternalRequestFile(
          requestId,
          toolArgs,
          abortController.signal
        );
        return;
      }

      // 1. 解析 toolName 和 methodName。VCP 文本协议还支持同一工具的
      // 批量调用（command1/path1, command2/path2, ...）。
      const indexedToolArgs = splitIndexedToolArgs(toolArgs);
      const calls = indexedToolArgs || [toolArgs];
      const results: any[] = [];

      for (const [index, callArgs] of calls.entries()) {
        results.push(
          await this.executeRegisteredTool(
            toolName,
            callArgs,
            calls.length > 1 ? `${requestId}_${index + 1}` : requestId,
            abortController.signal,
            () => abortController.abort(),
            callbackToken
          )
        );
      }

      // 所有批次都使用内容块，业务对象数组不能直接用作 VCP content。
      const result =
        calls.length > 1
          ? {
              content: results.flatMap((item) => item.content),
              ...(results.some((item) => item.success === false)
                ? { success: false }
                : {}),
            }
          : results[0];
      abortController.signal.throwIfAborted();
      this.sendToolResult({
        requestId,
        status: "success",
        result,
      });
    } catch (error: any) {
      this.ports.logger.warn("VCP 工具调用失败", { requestId, toolName });

      // 6. 回传错误
      this.sendToolResult({
        requestId,
        status: "error",
        error: error.message || String(error),
      });
    } finally {
      clearTimeout(lifetime);
      this.fingerprints.delete(requestId);
      this.inFlightControllers.delete(requestId);
    }
  }

  /**
   * 处理内置文件请求工具
   */
  private parseLocalFileUrl(fileUrl: unknown): string {
    if (typeof fileUrl !== "string" || !fileUrl.trim()) {
      throw new Error("internal_request_file 缺少 fileUrl");
    }

    let url: URL;
    try {
      url = new URL(fileUrl);
    } catch {
      throw new Error("internal_request_file 只接受格式正确的 file:// URL");
    }
    if (url.protocol !== "file:") {
      throw new Error("internal_request_file 只接受 file:// URL");
    }
    if (url.username || url.password || url.port || url.search || url.hash) {
      throw new Error("file:// URL 不允许凭据、端口、查询参数或片段");
    }
    if (url.hostname && url.hostname !== "localhost") {
      throw new Error("internal_request_file 不允许 UNC 或远程主机路径");
    }

    let filePath = decodeURIComponent(url.pathname);
    if (/^\/[a-zA-Z]:/.test(filePath)) filePath = filePath.slice(1);
    if (
      !filePath ||
      (!filePath.startsWith("/") && !/^[a-zA-Z]:[\/]/.test(filePath))
    ) {
      throw new Error("file:// URL 必须解析为本机绝对路径");
    }
    return filePath;
  }

  private async readExternalFile(
    requestId: string,
    filePath: string,
    signal?: AbortSignal
  ): Promise<ExternalFileTransferResult> {
    signal?.throwIfAborted();
    return this.ports.readFile(
      {
        operationId: crypto.randomUUID(),
        path: filePath,
        source: { type: "vcp", serverId: this.serverId, requestId },
      },
      { signal }
    );
  }

  private async handleInternalRequestFile(
    requestId: string,
    args: any,
    signal?: AbortSignal
  ) {
    const result = await this.readExternalFile(
      requestId,
      this.parseLocalFileUrl(args.fileUrl),
      signal
    );
    this.sendToolResult({
      requestId,
      status: "success",
      result: {
        status: "success",
        fileData: result.fileData,
        mimeType: result.mimeType,
        size: result.size,
      },
    });
  }
}
