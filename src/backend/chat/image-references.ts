// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { generateAssetPlaceholder } from "../../shared/chat/asset-placeholders";
import type { ToolMediaScope } from "../tools/types";
import type { LocalMediaReference } from "../../types/local-media";
import type { ProcessableMessage } from "../../shared/chat/context";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { fromLocalMedia } from "../../shared/chat/pipeline-attachment";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";

export function isJsonAttachment(file: {
  type: string;
  name: string;
  mimeType: string;
}) {
  return (
    (file.type === "document" || file.type === "other") &&
    (file.mimeType === "application/json" || /\.json$/i.test(file.name))
  );
}

export function mediaReferences(attachments: readonly PipelineAttachment[]) {
  return attachments.flatMap((attachment, index) =>
    attachment.source.kind === "asset-library" &&
    (isJsonAttachment(attachment) ||
      ((attachment.type === "image" ||
        attachment.type === "audio" ||
        attachment.type === "video") &&
        attachment.mimeType.startsWith(attachment.type + "/")))
      ? [
          {
            id: attachment.id,
            name: attachment.name,
            position: index + 1,
            ...(attachment.type === "image" ? { image: true } : {}),
            receipt: attachment.agentImageResult === "receipt",
          },
        ]
      : []
  );
}

/** Native tool messages replay their wire payload; authorization comes from the saved local assets. */
export function toolMediaReferences(node: ChatMessageNode) {
  return mediaReferences((node.localMedia ?? []).map(fromLocalMedia));
}

export function mediaReferenceList(
  refs: ProcessableMessage["_mediaReferences"]
) {
  if (!refs?.length) return "";
  const lines = refs.map(
    ({ id, name, position }) =>
      `附件 ${position} · ${name.replace(/[\r\n]/g, " ")} · asset_id: ${id}`
  );
  // A real ID here would be consumed by attachment transcription later in the pipeline.
  if (refs.some((ref) => ref.image))
    lines.push(
      `回复中可用 <img src="${generateAssetPlaceholder("图片ID")}"> 引用图片，图片ID 填对应的 asset_id。`
    );
  return "\n\n" + lines.join("\n");
}

export function replayMediaAttachment(media: LocalMediaReference) {
  // Local file reads use the same attachment pipeline as assets and VCP media.
  return media.agentImageResult !== "receipt";
}

export function isAgentImageDelivery(image: {
  agentImageResult?: LocalMediaReference["agentImageResult"];
}) {
  return (
    image.agentImageResult === "auto" || image.agentImageResult === "inspect"
  );
}

export function agentImageUnavailable(name: string) {
  return `\n[图片 ${name}：本轮没有可供模型查看的图片内容]\n`;
}

/** Readable assets come from the messages retained by the context pipeline. */
export function collectMediaReferenceIds(
  messages: readonly ProcessableMessage[]
) {
  const readable = new Set<string>();
  const visit = (msg: ProcessableMessage) => {
    for (const { id } of msg._mediaReferences ?? []) readable.add(id);
    for (const source of msg._mergedSources ?? []) visit(source);
  };
  messages.forEach(visit);
  return [...readable];
}

/** Receipts delivered after prompt assembly: serial calls and mixed hosted/local turns. */
export function extendMediaScope(
  scope: ToolMediaScope,
  media: readonly LocalMediaReference[]
): ToolMediaScope {
  if (!media.length) return scope;
  return {
    ...scope,
    referenceMediaAssetIds: [
      ...new Set([
        ...(scope.referenceMediaAssetIds ?? []),
        ...media.filter((item) => item.assetPath).map(({ id }) => id),
      ]),
    ],
  };
}
