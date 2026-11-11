// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "./backend-tools-client";
import { executeBackendTask } from "./backend-task-client";
import { mkdir, writeFile, remove } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { createModuleLogger } from "@/utils/logger";
import {
  CHAT_OUTPUT_TOOL,
  CHAT_OUTPUT_INPUT_DIRECTORY,
  CHAT_OUTPUT_MAX_BYTES,
  type ChatOutputResult,
} from "@/shared/runtime/chat-outputs";
const logger = createModuleLogger("chat/output-inputs");
/** The caller freezes its draft before selection; accepted input stays owned until settlement. */
export async function saveChatOutput(
  destination: string,
  input: string | Uint8Array
): Promise<ChatOutputResult> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input.slice();
  if (bytes.byteLength > CHAT_OUTPUT_MAX_BYTES)
    throw Error("保存内容需在 64 MiB 以内");
  // Complete backend startup sweeping before the first window creates an input.
  await backendToolsClient.list();
  const directory = await join(
    await getAppConfigDir(),
    CHAT_OUTPUT_INPUT_DIRECTORY
  );
  await mkdir(directory, { recursive: true });
  const source = await join(directory, crypto.randomUUID() + ".bin");
  await writeFile(source, bytes, { createNew: true });
  return executeBackendTask<ChatOutputResult>(
    CHAT_OUTPUT_TOOL,
    "save",
    { source, destination },
    undefined,
    async () => {
      try {
        await remove(source);
      } catch (error) {
        logger.warn("清理未受理保存暂存失败，将在下次启动时重试", error);
      }
    }
  );
}
export const saveChatCorruptionDiagnostics = (destination: string) =>
  executeBackendTask<ChatOutputResult>(CHAT_OUTPUT_TOOL, "diagnostics", {
    destination,
  });
