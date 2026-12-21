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

import type { ChatSessionIndex } from "../session";

export interface FavoriteFolder {
  id: string;
  name: string;
  icon?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionsIndex {
  version: string;
  /** 历史会话 ID；null 表示新会话入口，草稿 ID 仅保存在内存中。 */
  currentSessionId: string | null;
  sessions: ChatSessionIndex[];
  favoriteFolders?: FavoriteFolder[];
}

export interface RecoveryState {
  status: "ready" | "recovering" | "corrupt";
  failedSessionCount: number;
  scannedSessionCount: number;
}
