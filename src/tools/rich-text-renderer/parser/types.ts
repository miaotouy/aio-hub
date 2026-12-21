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

import type { AstNode, LlmThinkRule } from "../../../shared/rich-text/types";
import type {
  VcpCitationSource,
  VcpCitationTarget,
} from "./utils/vcp-citation";

// ============ 令牌定义 ============

export type Token =
  | { type: "text"; content: string; raw?: string; entityDecoded?: boolean }
  | { type: "newline"; count: number; nextIndent?: number }
  | {
      type: "html_open";
      tagName: string;
      attributes: Record<string, string>;
      selfClosing: boolean;
      raw: string;
    }
  | { type: "html_close"; tagName: string; raw: string }
  | { type: "html_comment"; content: string; raw: string }
  | { type: "strong_delimiter"; marker: "**" | "__"; raw: string }
  | { type: "em_delimiter"; marker: "*" | "_"; raw: string }
  | { type: "triple_delimiter"; marker: "***"; raw: string }
  | { type: "inline_code"; content: string }
  | { type: "strikethrough_delimiter"; marker: "~~"; raw: string }
  | { type: "subscript_delimiter"; marker: "~"; raw: string }
  | { type: "superscript_delimiter"; marker: "^"; raw: string }
  | { type: "quote_delimiter"; marker: "“" | "”" | '"'; raw: string }
  | { type: "image_marker"; raw: string }
  | {
      type: "link_text_open";
      raw: string;
      vcpCitationSource?: VcpCitationSource;
    }
  | { type: "link_text_close"; raw: string }
  | { type: "link_url_open"; raw: string }
  | { type: "link_url_close"; raw: string }
  | { type: "heading_marker"; level: number; raw: string }
  | { type: "blockquote_marker"; raw: string }
  | {
      type: "list_marker";
      ordered: boolean;
      raw: string;
      indent: number;
      start?: number;
    }
  | { type: "hr_marker"; raw: string }
  | { type: "code_fence"; language: string; raw: string; closed?: boolean }
  | { type: "reference_definition"; label: string; href: string; title: string }
  | { type: "katex_block"; content: string }
  | { type: "katex_inline"; content: string }
  | { type: "autolink"; url: string; raw: string }
  | {
      type: "vcp_tool";
      raw: string;
      closed: boolean;
      tool_name: string;
      pendingIdentity?: "tool_name" | "command";
      command: string;
      maid?: string;
      args: Record<string, string>;
      isResult?: boolean;
      status?: string;
      resultContent?: string;
      /** 渲染侧对错误 VCP 围栏执行恢复时展示的诊断信息 */
      fenceError?: string;
    }
  | {
      type: "vcp_role";
      raw: string;
      role: "user" | "assistant" | "system";
      variant?: "tool_summary" | "tool_batch";
      content: string;
      closed: boolean;
    }
  | {
      type: "vcp_daily_note";
      raw: string;
      content: string;
      closed: boolean;
    };

// ============ 解析器上下文 ============

export interface TokenizerOptions {
  /** 是否启用仅显示侧的 VCP 围栏模糊恢复 */
  vcpFuzzyModeEnabled?: boolean;
}

export interface ParserOptions {
  llmThinkTagNames: Set<string>;
  llmThinkRules: LlmThinkRule[];
  vcpFuzzyModeEnabled: boolean;
}

export interface ParserContext {
  parseBlocks(tokens: Token[]): AstNode[];
  parseInlines(tokens: Token[], allowVcpCitations?: boolean): AstNode[];
  getOptions(): ParserOptions;
  getReference?(label: string): { href: string; title: string } | undefined;
  getVcpCitation?(number: string): VcpCitationTarget | undefined;
}
