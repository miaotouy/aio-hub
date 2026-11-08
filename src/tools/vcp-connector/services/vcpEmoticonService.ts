// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { createVcpSettingsClient } from "@/services/backend-vcp-settings-client";
import { createVcpEmoticonProjection } from "@/services/vcp-emoticon-projection";
import type { VcpEmoticonSnapshot } from "@/shared/vcp/emoticons";
let projection: ReturnType<typeof createVcpEmoticonProjection> | undefined;
/** Window-local observation, initialized by chat asset resolution even before the VCP page opens. */
export function getVcpEmoticonProjection() {
  if (!projection) {
    projection = createVcpEmoticonProjection({
      listen,
      settings: () => createVcpSettingsClient("connection").read(),
      read: () =>
        backgroundJsRuntimeBridge.call<VcpEmoticonSnapshot>(
          "vcpEmoticons.read",
          {}
        ),
      refresh: () =>
        backgroundJsRuntimeBridge.call<VcpEmoticonSnapshot>(
          "vcpEmoticons.refresh",
          {},
          120000
        ),
    });
    void projection.start();
  }
  return projection;
}
