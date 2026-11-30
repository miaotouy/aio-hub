// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import type { LocalMediaReference } from "../../types/local-media";

const extensions = new Map(
  Object.entries(MIME_TYPE_MAP)
    .filter(
      ([ext, mime]) => /^(image|audio|video)\//.test(mime) && ext !== "svg"
    )
    .reverse()
    .map(([ext, mime]) => [mime, ext])
);

// FileOperator forms some MIME types by prefixing the file extension.
extensions.set("audio/m4a", "m4a");
extensions.set("audio/x-wav", "wav");
extensions.set("video/mov", "mov");

export function vcpToolMediaExtension(mime: string) {
  return extensions.get(mime);
}

export function vcpToolMediaPath({
  id,
  mimeType,
}: Pick<LocalMediaReference, "id" | "mimeType">) {
  const ext = vcpToolMediaExtension(mimeType);
  if (!ext || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
    return undefined;
  return `workspace/vcp-tool-results/${id}.${ext}`;
}
