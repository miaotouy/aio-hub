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

import type { CanvasMetadata } from "./metadata";
export type CanvasProjectHealth =
  "healthy" | "missing" | "unindexed" | "corrupted";

// 画布列表项（用于管理界面展示）
export interface CanvasListItem {
  metadata: CanvasMetadata;
  status: "idle" | "open" | "dirty" | "syncing";
  dirtyFileCount: number; // 有多少未提交的更改
  health?: CanvasProjectHealth;
}

// 文件树节点
export interface CanvasFileNode {
  name: string;
  path: string; // 相对于画布根目录的路径
  isDirectory: boolean;
  children?: CanvasFileNode[];
  size?: number;
  status: "clean" | "modified" | "new" | "deleted";
}
