// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatPipelineScope } from "./chat/pipeline-runtime";
import type { ChatSessionDetail } from "../shared/chat/session";
import { supportsVisualToolPreview } from "../shared/chat/channel-tool-handling";
import { randomUUID } from "node:crypto";
import type { PreviewEnvironment } from "../shared/chat/preview-artifacts";
import type { ChatMessageNode } from "../shared/chat/types/message";
import {
  PREVIEW_BLOCK_HEIGHT,
  PREVIEW_TIMEOUT_MS,
  type PreviewContent,
  type VisualPreviewJob,
  type VisualPreviewQueue,
  type VisualPreviewResult,
} from "../shared/runtime/visual-preview";
import type { PreviewSnapshot } from "./chat/preview-artifacts";
import type { RenderPreviewPorts } from "./file-operator/render-preview";
import { ToolRuntimeError, type ToolCallContext } from "./tools/types";

/** A later sibling starts a separate lane; adding it leaves the original branch key stable. */
export function canvasBranchOwner(session: ChatSessionDetail, leaf: string) {
  for (let id: string | null = leaf; id;) {
    const parent: string | null = session.nodes[id]?.parentId ?? null;
    if (parent && session.nodes[parent].childrenIds.indexOf(id) > 0)
      return JSON.stringify([session.id, id]);
    id = parent;
  }
  return JSON.stringify([session.id, session.rootNodeId]);
}
export function canDeliverPreviews(
  pipeline: ChatPipelineScope,
  modelId: string
) {
  const { profile, vcpWsUrl, processorIds } = pipeline;
  return (
    supportsVisualToolPreview(profile, modelId, vcpWsUrl) &&
    processorIds.includes("primary:session-loader") &&
    !!pipeline.agent.toolCallConfig?.enabled
  );
}
export interface PreviewDisplay {
  environment: PreviewEnvironment;
  themeVariables: Record<string, string>;
  maxDimension: number;
}
interface Run {
  owner: string;
  canViewImages: boolean;
  display?: PreviewDisplay;
  editedCanvas?: boolean;
  images: Map<string, string>;
  snapshots: Map<string, PreviewSnapshot>;
}
interface Pending {
  job: VisualPreviewJob;
  claimed: boolean;
  settle(result: VisualPreviewResult): void;
}
function unavailable(message: string): never {
  throw new ToolRuntimeError("VISUAL_PREVIEW_UNAVAILABLE", message);
}

/** Inspection images and screenshots are deliberately kept outside both the task journal and the session document. */
export class VisualPreviews {
  private jobs = new Map<string, Pending>();
  private runs = new Map<string, Run>();
  constructor(private notify?: () => void) {}
  get available() {
    return !!this.notify;
  }
  begin(
    id: string,
    owner: string,
    display?: PreviewDisplay,
    canViewImages = !!display
  ) {
    this.runs.set(id, {
      owner,
      canViewImages,
      display,
      images: new Map(),
      snapshots: new Map(),
    });
    return () => {
      this.runs.delete(id);
    };
  }
  run(id?: string) {
    return id ? this.runs.get(id) : undefined;
  }
  private require(context: ToolCallContext) {
    const run = this.run(context.chatGenerationId);
    if (!this.notify || !run?.display || !context.agent)
      unavailable("请从支持图片输入和本地工具续轮的桌面聊天发起预览");
    return { run, display: run.display };
  }
  chat(
    assetMedia?: RenderPreviewPorts["assetMedia"],
    recheckAgentImages?: RenderPreviewPorts["recheckAgentImages"]
  ): RenderPreviewPorts {
    return {
      assetMedia,
      recheckAgentImages,
      captureAppearance: (sample, width, context) => {
        const {
          display: { environment, themeVariables },
        } = this.require(context);
        return this.capture(
          {
            kind: "appearance",
            sample,
            dark: environment.dark,
            themeVariables,
          },
          width,
          800,
          context,
          recheckAgentImages && (() => recheckAgentImages(context))
        );
      },
      capture: async ({ width: requested, ...artifact }, context) => {
        const {
          display: { environment, themeVariables },
        } = this.require(context);
        const width = requested ?? environment.width;
        const warnings = await this.capture(
          { kind: "chat", artifact, environment, themeVariables },
          width,
          PREVIEW_BLOCK_HEIGHT,
          context,
          recheckAgentImages && (() => recheckAgentImages(context))
        );
        return { width, warnings };
      },
      hasPreview: (path, context) =>
        this.run(context.chatGenerationId)?.snapshots.has(path) ?? false,
      bind: (snapshot, context) => {
        this.require(context).run.snapshots.set(snapshot.path, snapshot);
      },
    };
  }
  images(id: string, node?: ChatMessageNode) {
    const run = this.run(id);
    if (!run?.images.size || node?.role !== "tool") return [];
    return (node.metadata?.toolCalls ?? []).flatMap((call) => {
      const taskId = call.resultMetadata?.taskId;
      const image =
        call.status === "success" &&
        typeof taskId === "string" &&
        run.images.get(taskId);
      return image ? [image] : [];
    });
  }
  async capture(
    content: PreviewContent,
    width: number,
    height: number,
    context: ToolCallContext,
    check?: () => Promise<void>
  ) {
    const { display, run } = this.require(context);
    const id = randomUUID();
    const job = {
      id,
      content,
      width,
      height,
      maxDimension: display.maxDimension,
    };
    const signal = context.signal;
    signal.throwIfAborted();
    const result = await new Promise<VisualPreviewResult>((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.jobs.delete(id);
      };
      const abort = () => {
        end();
        this.notify?.();
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        end();
        this.notify?.();
        reject(
          new ToolRuntimeError(
            "VISUAL_PREVIEW_TIMEOUT",
            "桌面视口未响应，请确认主窗口已打开后重试"
          )
        );
      }, PREVIEW_TIMEOUT_MS + 8000);
      signal.addEventListener("abort", abort, { once: true });
      this.jobs.set(id, {
        job,
        claimed: false,
        settle(value) {
          end();
          resolve(value);
        },
      });
      this.notify?.();
    });
    if ("error" in result) unavailable(result.error);
    await check?.();
    signal.throwIfAborted();
    run.images.set(context.taskId, result.image);
    return result.warnings;
  }
  claim(): VisualPreviewQueue {
    const jobs: VisualPreviewJob[] = [];
    for (const pending of this.jobs.values()) {
      if (pending.claimed) continue;
      pending.claimed = true;
      jobs.push(pending.job);
    }
    return { active: [...this.jobs.keys()], jobs };
  }
  finish(payload: unknown) {
    const result = payload as VisualPreviewResult;
    const pending = this.jobs.get(result?.id);
    if (!pending?.claimed) return false;
    const { id } = pending.job;
    if ("error" in result)
      pending.settle({ id, error: String(result.error).slice(0, 500) });
    else if (
      typeof result.image === "string" &&
      result.image.startsWith("iVBORw0KGgo") &&
      Array.isArray(result.warnings)
    )
      pending.settle({
        id,
        image: result.image,
        warnings: result.warnings
          .slice(0, 8)
          .map((w) => String(w).slice(0, 240)),
      });
    else pending.settle({ id, error: "预览画面无效，请缩小作品后重试" });
    return true;
  }
}
