// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invoke } from "@/platform/native/core";
import { createModuleLogger } from "@/utils/logger";
import { getLocalISOString } from "@/utils/time";
import type { ToolContext } from "@/services/types";
import type {
  JinaFetchOptions,
  RawFetchPayload,
  WebDistilleryConfig,
} from "../../types";
import { jinaRequest, createJinaPage } from "@/shared/web-distillery/cloud";
const logger = createModuleLogger("web-distillery/jina");
export async function fetchJina(
  options: JinaFetchOptions,
  config: WebDistilleryConfig,
  context?: ToolContext
) {
  logger.info("Starting jinaFetch", { url: options.url });
  context?.reportStatus("正在通过 Jina Reader 云端引擎提炼内容...");
  const request = jinaRequest(options, config);
  const payload = await invoke<RawFetchPayload>("distillery_quick_fetch", {
    url: request.url,
    options: request,
  });
  return createJinaPage(options, config, payload, getLocalISOString());
}
