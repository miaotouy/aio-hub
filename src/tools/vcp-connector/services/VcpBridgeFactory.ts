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

import { useVcpRuntimeStore } from "../stores/vcpRuntimeStore";
/** UI refresh facade; service factories and remote calls live in Bun. */
export const vcpBridgeFactory = {
  async refresh() {
    const runtime = useVcpRuntimeStore();
    if (!(await runtime.command("refreshBridge")))
      throw new Error(runtime.error || "VCP 桥接清单刷新失败，请重试");
  },
};
