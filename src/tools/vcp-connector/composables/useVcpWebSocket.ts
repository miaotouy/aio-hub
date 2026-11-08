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

import { computed } from "vue";
import { useVcpStore } from "../stores/vcpConnectorStore";

/**
 * useVcpWebSocket Composable
 * 现在它只是 useVcpStore 的一个简单包装，
 * 连接命令经 Store 转交 Bun，组件只持有运行态投影。
 */
export function useVcpWebSocket() {
  const store = useVcpStore();

  return {
    connect: store.connect,
    disconnect: store.disconnect,
    reconnect: store.reconnect,
    isConnecting: computed(() => store.isConnecting),
    connectionStatus: computed(() => store.connection.status),
  };
}
