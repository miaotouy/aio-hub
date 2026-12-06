// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "./types/message";
import type { LocalMediaReference } from "../../types/local-media";

/** Gallery placement and process folding share media origins; model delivery is separate. */
export function projectMessageMedia(
  message: Pick<ChatMessageNode, "role" | "localMedia">,
  continuous = false
) {
  const images: LocalMediaReference[] = [];
  const attachments: LocalMediaReference[] = [];
  let hasDeliverable = false;
  for (const media of message.localMedia ?? []) {
    const library = !!media.assetPath;
    const vcp = !!media.vcpToolAttachment;
    // Keep asset-backed results visible even when a particular layout summarizes inspection.
    hasDeliverable ||= message.role !== "tool" || library || vcp;
    if (message.role === "assistant") {
      if (library && media.agentImageResult) images.push(media);
    } else if (message.role === "tool") {
      if (vcp) attachments.push(media);
      else if (
        library &&
        media.type === "image" &&
        (continuous || media.agentImageResult !== "inspect")
      )
        images.push(media);
    }
  }
  return { images, attachments, hasDeliverable };
}
