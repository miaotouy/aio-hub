// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assertCanvasId } from "../../shared/canvas/paths";
import type { VisualPreviews } from "../visual-previews";
import { ToolRuntimeError, type ToolMethod } from "../tools/types";
import type { CanvasFiles } from "./files";

function dimension(input: unknown, fallback: number) {
  if (input === undefined) return fallback;
  if (
    typeof input !== "number" ||
    !Number.isInteger(input) ||
    input < 1 ||
    input > 4096
  )
    throw new ToolRuntimeError(
      "CANVAS_VIEWPORT_INVALID",
      "请将预览宽高设为 1 至 4096 之间的整数"
    );
  return input;
}
export function canvasVisualPreview(
  files: CanvasFiles,
  previews: VisualPreviews
): ToolMethod {
  return {
    metadata: {
      name: "preview_canvas",
      displayName: "预览画布",
      agentCallable: true,
      requiresVisualPreview: true,
      description:
        "查看画布工作稿或已保存项目的首屏截图。宽高用 CSS 像素，例如 390 × 844。工作稿由审查卡自动交付，回复中直接描述画面和改动即可。",
      parameters: [
        {
          name: "canvasId",
          required: false,
          type: "string",
          description: "省略时使用绑定的画布",
        },
        { name: "width", required: false, type: "number" },
        { name: "height", required: false, type: "number" },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      const canvasId = args.canvasId ?? context.settings.canvasId;
      try {
        assertCanvasId(canvasId);
      } catch {
        throw new ToolRuntimeError(
          "CANVAS_BINDING_REQUIRED",
          "请绑定画布，或在调用时指定画布项目"
        );
      }
      const owner = previews.run(context.chatGenerationId)?.owner;
      if (!owner)
        throw new ToolRuntimeError(
          "CANVAS_BINDING_REQUIRED",
          "请从当前对话发起预览"
        );
      const state = await files.previewState(canvasId, owner);
      const width = dimension(args.width, 1280),
        height = dimension(args.height, 720);
      const warnings = await previews.capture(
        { kind: "canvas", canvasId, revision: state.revision },
        width,
        height,
        context,
        async () => {
          const current = await files.previewState(canvasId, owner);
          if (current.revision !== state.revision)
            throw new ToolRuntimeError(
              "CANVAS_PREVIEW_CHANGED",
              "取图时画布内容已更新，请重新预览最新版本"
            );
        }
      );
      return {
        source:
          state.draft || Object.keys(state.preview).length
            ? "draft"
            : "project",
        width,
        height,
        warnings,
      };
    },
  };
}
