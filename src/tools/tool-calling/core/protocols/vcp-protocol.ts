// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "@/utils/logger";
import { VcpToolCallingProtocol as PortableVcpToolCallingProtocol } from "../../../../shared/tool-calling/vcp-protocol-core";
export {
  buildMethodDescription,
  TOOL_DEFINITION_START,
  TOOL_DEFINITION_END,
} from "../../../../shared/tool-calling/vcp-definitions";
/** Renderer diagnostics adapter; parsing and formatting are shared with Bun. */
export class VcpToolCallingProtocol extends PortableVcpToolCallingProtocol {
  constructor() {
    super(createModuleLogger("tool-calling/vcp-protocol"));
  }
}
