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

import { invoke } from "@/platform/native/core";
import { join } from "@/platform/native/path";

// Only the host knows which data directory it locked. Retry failed requests on next use.
let configDir: Promise<string> | undefined;

export function getAppConfigDir(): Promise<string> {
  configDir ??= invoke<string>("get_app_config_dir")
    .then((root) => {
      if (!root?.trim()) throw new Error("无法获取应用数据目录");
      return root;
    })
    .catch((error) => {
      configDir = undefined;
      throw error;
    });
  return configDir;
}

export async function getDefaultAppWorkDir(): Promise<string> {
  return join(await getAppConfigDir(), "workspace");
}
