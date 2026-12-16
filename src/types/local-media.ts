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

export interface VcpLocalMediaBinding {
  root: string;
  server: string;
  /** The path is relative to the VCP installation when supplied by an output or service link. */
  output?: string;
}

/** 工具媒体引用。文件可留在原处，也可由资产库管理。 */
export interface LocalMediaReference {
  id: string;
  type: "image" | "audio" | "video";
  name: string;
  /** 经安全解析的本地绝对路径。 */
  path: string;
  /** Relative catalog path for a generated asset; the chat pipeline reads it as a library attachment. */
  assetPath?: string;
  /** Attachment shown in the VCP tool card, including legacy workspace files. */
  vcpToolAttachment?: true;
  vcpLocal?: VcpLocalMediaBinding;
  /** Model delivery for image tool results. An explicit inspection has no separate chat gallery. */
  agentImageResult?: "auto" | "receipt" | "inspect";
  /** Backend-authored generate_image receipt, including ID-only delivery. */
  generatedByAgentId?: string;
  mimeType: string;
  size: number;
  /** 原始工具调用已对该文件完成审批。 */
  approvalGranted?: boolean;
}
