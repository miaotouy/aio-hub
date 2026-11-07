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

import type { ToolRegistry } from "@/services/types";
import { useVcpStore } from "./stores/vcpConnectorStore";
import { useVcpDistributedStore } from "./stores/vcpDistributedStore";
import { useVcpDistributedNode } from "./composables/useVcpDistributedNode";
import { vcpBridgeFactory } from "./services/VcpBridgeFactory";

export class VcpConnectorRegistry implements ToolRegistry {
  public readonly id = "vcp-connector";
  public readonly runMode = "main-only";
  public readonly name = "VCP 连接器";
  public readonly description = "VCP 分布式连接与监控中心";

  public readonly startupConfig = {
    label: "VCP 自动连接",
    description: "应用启动时自动尝试连接到 VCP 服务器",
    defaultEnabled: false,
  };
  public async onStartup() {
    const vcpStore = useVcpStore();
    const distStore = useVcpDistributedStore();
    const { startDistributedNode } = useVcpDistributedNode();

    // 等待 store 的异步 init() 完成（配置加载），再触发连接
    // 否则 wsUrl/vcpKey 为空，connect() 会静默失败
    await Promise.all([vcpStore.initPromise, distStore.initPromise]);

    if (!vcpStore.autoConnect) return;

    // 配置加载期间可能关闭启动项，连接前再次确认当前设置
    vcpStore.connect();

    // 启动分布式节点逻辑（包括工具注册和心跳）
    // 这样即便不点开 VCP 界面，自启后也能正常注册工具
    startDistributedNode();
  }

  public getMetadata() {
    return {
      methods: [],
    };
  }
}

export default [new VcpConnectorRegistry(), vcpBridgeFactory];
