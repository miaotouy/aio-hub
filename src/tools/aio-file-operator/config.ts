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
 * aio-file-operator 默认配置
 */
import {
  DEFAULT_MAX_FILE_SIZE,
  DEFAULT_MAX_READ_TEXT_BYTES,
} from "../../shared/file-operator/security-defaults";
import { getAppWorkDir } from "@/utils/appPath";
import type { AioFileOperatorConfig } from "../../shared/file-operator/types";
import { desktopDir, documentDir, downloadDir } from "@/platform/native/path";

/** 默认允许的沙箱目录（用户可配置） */
export const DEFAULT_ALLOWED_DIRECTORIES: string[] = [];

/** 使用系统目录 API，兼容目录重定向；不可用的目录保持关闭。 */
export async function getDefaultAllowedDirectories(): Promise<string[]> {
  const results = await Promise.allSettled([
    desktopDir(),
    documentDir(),
    downloadDir(),
    getAppWorkDir(),
  ]);
  return [
    ...new Set(
      results.flatMap((result) =>
        result.status === "fulfilled" && result.value
          ? [result.value.replace(/\\/g, "/")]
          : []
      )
    ),
  ];
}

/** 默认配置 */
export const DEFAULT_CONFIG: AioFileOperatorConfig = {
  allowedDirectories: DEFAULT_ALLOWED_DIRECTORIES,
  blackListRules: [],
  sandboxMode: "whitelist",
  maxFileSize: DEFAULT_MAX_FILE_SIZE,
  maxReadTextBytes: DEFAULT_MAX_READ_TEXT_BYTES,
  enableAuditLog: true,
  overwritePolicy: "follow",
  logPanelWidth: 350,
  isLogCollapsed: false,
};
