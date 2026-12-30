// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { appearanceSample } from "./appearance-preview";
import type { AppearanceSample } from "../../shared/runtime/visual-preview";
import { getToolWorkDirectory } from "../../background-runtime/host/tool-work-directory";
import type {
  PreviewArtifact,
  PreviewArtifactMode,
} from "../../shared/chat/preview-artifacts";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import {
  inlinePreviewArtifact,
  type PreviewSnapshot,
} from "../chat/preview-artifacts";
import {
  ToolRuntimeError,
  type ToolCallContext,
  type ToolMethod,
} from "../tools/types";
import {
  type createFileAccess,
  decodeWorkspaceReference,
  decodeWorkspaceText,
  workspaceFilename,
  workspacePath,
} from "./file-access";
import type { AssetMediaPorts } from "./inspect-media";
import type { FileOperationLanes } from "./lanes";
import {
  snapshotPreviewImages,
  type PreviewAgentImageReader,
} from "./preview-images";

export interface PreviewCaptureRequest extends PreviewArtifact {
  width?: number;
}
export interface RenderPreviewPorts {
  assetMedia?: AssetMediaPorts;
  readAgentImage?: PreviewAgentImageReader;
  recheckAgentImages?(context: ToolCallContext): Promise<void>;
  captureAppearance?(
    sample: AppearanceSample,
    width: number,
    context: ToolCallContext
  ): Promise<string[]>;
  capture(
    request: PreviewCaptureRequest,
    context: ToolCallContext
  ): Promise<{
    width: number;
    warnings?: string[];
  }>;
  hasPreview?(path: string, context: ToolCallContext): boolean;
  bind(
    snapshot: PreviewSnapshot,
    context: ToolCallContext
  ): void | Promise<void>;
}

function autoMode(file: string, source: string): PreviewArtifactMode {
  if (/\.svg$/i.test(file)) return "svg";
  return /^\s*<!doctype\s+html\s*>/i.test(source) ? "interactive" : "message";
}

export function createRenderPreviewMethod(
  root: string,
  files: ReturnType<typeof createFileAccess>,
  lanes: FileOperationLanes,
  ports: RenderPreviewPorts
): ToolMethod {
  return {
    metadata: {
      name: "render_preview",
      displayName: "预览聊天作品",
      description:
        "预览工作区里已保存的 Markdown、HTML 或 SVG 作品并附截图。self 和 aio-asset:/组/名称 指当前发言角色。预览其他角色的开场白时，用 aio-asset://目标短码/组/名称，需有该组读取权限。展示时将本次 embed 独占一行；修改后重新预览。",
      agentCallable: true,
      requiresVisualPreview: true,
      executionMode: "sync",
      parameters: [
        {
          name: "path",
          type: "string",
          required: true,
          description:
            "会话工作区相对路径，如 scene/card.md 或 workspace:scene/card.md",
        },
        {
          name: "mode",
          required: false,
          type: "'auto' | 'message' | 'interactive' | 'svg' | 'appearance'",
          description:
            "默认 auto；message 按聊天混排 Markdown/HTML；interactive 运行完整网页；appearance 试摆工作区 chatAppearance JSON，附截图并列出 unresolved 素材，仅试摆",
        },
        {
          name: "activity",
          type: "'idle' | 'thinking' | 'tool' | 'reply' | 'error'",
          required: false,
          description: "外观试摆活动，默认 idle",
        },
        {
          name: "interactions",
          type: "string[]",
          required: false,
          description:
            "外观试摆可叠加 readingHistory、inputFocused、hasDraft、hasAttachments、dragging、waitingApproval",
        },
        {
          name: "width",
          required: false,
          type: "number",
          description: "1–4096 CSS 像素，默认聊天正文宽度，外观试摆默认 1280",
        },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      context.signal.throwIfAborted();
      const file =
        typeof args.path === "string"
          ? decodeWorkspaceReference(args.path)
          : args.path;
      try {
        return await preview({ ...args, path: file }, context);
      } catch (error) {
        context.signal.throwIfAborted();
        if (
          args.mode === "appearance" ||
          typeof file !== "string" ||
          !ports.hasPreview?.(file, context)
        )
          throw error;
        const reason = error instanceof Error ? error.message : "预览失败";
        throw new ToolRuntimeError(
          error instanceof ToolRuntimeError ? error.code : "PREVIEW_FAILED",
          `${reason}。该路径的标记仍指向上次成功预览的版本。要交付修改后的作品，请修正后重新预览。`
        );
      }
    },
  };
  async function preview(
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    const { chatSessionId, signal } = context;
    signal.throwIfAborted();
    if (!chatSessionId || !context.chatGenerationId)
      throw new ToolRuntimeError(
        "REFERENCE_CHAT_REQUIRED",
        "请在支持图片的聊天回复中预览作品"
      );
    const file = workspacePath(args.path);
    if (/[【】]/.test(file))
      throw new ToolRuntimeError(
        "INVALID_FILE_PATH",
        "请移除文件路径中的【】后重试"
      );
    const { mode = "auto", width } = args;
    if (
      mode !== "auto" &&
      mode !== "message" &&
      mode !== "interactive" &&
      mode !== "svg" &&
      mode !== "appearance"
    )
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请选择 auto、message、interactive、svg 或 appearance 模式"
      );
    if (
      width !== undefined &&
      (typeof width !== "number" ||
        !Number.isInteger(width) ||
        width < 1 ||
        width > 4096)
    )
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "预览宽度请填写 1 至 4096 的整数"
      );
    const directory = await getToolWorkDirectory(root, chatSessionId);
    const read = (relative: string) =>
      files.readWorkspaceBytes(
        workspaceFilename(directory, relative),
        context,
        "render_preview"
      );
    if (mode === "appearance") {
      if (!ports.captureAppearance)
        throw new ToolRuntimeError(
          "VISUAL_PREVIEW_UNAVAILABLE",
          "请在桌面聊天中试摆外观"
        );
      const source = await lanes.run(
        [directory],
        signal,
        async () => decodeWorkspaceText(await read(file)),
        "read"
      );
      const { sample, unresolved, warnings } = await appearanceSample(
        source,
        args,
        context,
        ports.readAgentImage
      );
      await ports.recheckAgentImages?.(context);
      const viewport = width ?? 1280;
      warnings.push(
        ...(await ports.captureAppearance(sample, viewport, context))
      );
      return {
        mode,
        width: viewport,
        activity: sample.activity,
        interactions: sample.interactions,
        unresolved,
        ...(warnings.length ? { warnings } : {}),
      };
    }
    // Reserve the workspace only while collecting the source and its dependent reads.
    const { snapshot, warnings } = await lanes.run(
      [directory],
      signal,
      async () => {
        const source = decodeWorkspaceText(await read(file));
        return snapshotPreviewImages(
          {
            path: file,
            source,
            mode: mode === "auto" ? autoMode(file, source) : mode,
          },
          read,
          ports.assetMedia,
          context,
          ports.readAgentImage
        );
      },
      "read"
    );
    await ports.recheckAgentImages?.(context);
    signal.throwIfAborted();
    const capture = await ports.capture(
      {
        ...inlinePreviewArtifact(snapshot),
        ...(width !== undefined ? { width } : {}),
      },
      context
    );
    signal.throwIfAborted();
    if (!Number.isInteger(capture.width) || capture.width < 1)
      throw new ToolRuntimeError(
        "PREVIEW_CAPTURE_FAILED",
        "未取得预览截图，请检查桌面窗口后重试"
      );
    const receipt = {
      mode: snapshot.mode,
      width: capture.width,
      embed: `【embed::workspace:${file}】`,
    };
    warnings.push(...(capture.warnings ?? []));
    await ports.bind(snapshot, context);
    return { ...receipt, ...(warnings.length ? { warnings } : {}) };
  }
}
