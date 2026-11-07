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

import type { ServiceMetadata, ToolRegistry } from "@/services/types";

/**
 * User Profile Manager 注册器
 *
 * 提供工具的基本信息用于系统注册。
 */
export default class UserProfileManagerRegistry implements ToolRegistry {
  public readonly id = "user-profile-manager";
  public readonly runMode = "any";
  public readonly name = "用户档案中心";
  public readonly description = "管理用户在对话中扮演的角色和身份档案";

  /**
   * 提供服务的元数据，用于服务监控和文档。
   */
  public getMetadata(): ServiceMetadata {
    return {
      methods: [],
    };
  }
}
