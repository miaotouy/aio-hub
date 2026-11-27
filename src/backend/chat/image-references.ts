// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LocalMediaReference } from "../../types/local-media";
import type { ProcessableMessage } from "../../shared/chat/context";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { fromLocalMedia } from "../../shared/chat/pipeline-attachment";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";

export function imageReferences(attachments: readonly PipelineAttachment[]) {
  return attachments.flatMap((attachment, index) =>
    attachment.type === "image" &&
    attachment.source.kind === "asset-library" &&
    attachment.mimeType.startsWith("image/")
      ? [
          {
            id: attachment.id,
            name: attachment.name,
            position: index + 1,
            receipt: attachment.agentImageResult === "receipt",
          },
        ]
      : []
  );
}

/** Native tool messages replay their wire payload; authorization comes from the saved local assets. */
export function toolImageReferences(node: ChatMessageNode) {
  return imageReferences((node.localMedia ?? []).map(fromLocalMedia));
}

export function imageReferenceList(
  refs: ProcessableMessage["_imageReferences"]
) {
  return refs?.length
    ? "\n\n" +
        refs
          .map(
            ({ id, name, position }) =>
              `附件 ${position} · ${name.replace(/[\r\n]/g, " ")} · asset_id: ${id}`
          )
          .join("\n")
    : "";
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

export function collectImageReferenceIds(
  messages: readonly ProcessableMessage[]
) {
  const ids = new Set<string>();
  const visit = (msg: ProcessableMessage) => {
    for (const { id } of msg._imageReferences ?? []) ids.add(id);
    for (const source of msg._mergedSources ?? []) visit(source);
  };
  messages.forEach(visit);
  return [...ids];
}
