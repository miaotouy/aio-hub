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

import type { MethodMetadata } from "@/services/types";
import type { ParsedToolRequest, ToolExecutionResult } from "./types";

export interface ToolDefinitionInput {
  factoryId?: string;
  /** Approved local sub-agent summaries for native ask only. */
  nativeDelegates?: { id: string; name: string; description: string }[];
  toolId: string;
  toolName: string;
  toolDescription?: string;
  methods: MethodMetadata[];
}

export interface ToolCallingProtocol {
  readonly id: string;
  generateToolDefinitions(input: ToolDefinitionInput[]): string;
  generateUsageInstructions(): string;
  parseToolRequests(finalText: string): ParsedToolRequest[];
  formatToolResults(results: ToolExecutionResult[]): string;
}
