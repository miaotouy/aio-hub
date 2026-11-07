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

/**
 * 智能体数据迁移服务
 * 负责处理不同版本间的数据格式兼容和迁移逻辑
 */

import { createModuleLogger } from "@/utils/logger";
import { useAnchorRegistry } from "@/tools/llm-chat/composables/ui/useAnchorRegistry";
import { createAgentMigrator } from "@/shared/agents/migration";
export const { migrateAgent, migrateAgents } = createAgentMigrator(
  createModuleLogger("llm-chat/agentMigrationService"),
  (id) => useAnchorRegistry().getAnchorById(id)
);
