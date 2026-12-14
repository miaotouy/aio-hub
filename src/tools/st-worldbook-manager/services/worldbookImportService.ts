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
 * 世界书导入服务
 */

import { isAgentExportType } from "@/shared/agents/exchange-format";
import { normalizeWorldbook } from "../../../shared/worldbooks/import";
import { STWorldbook } from "../../../shared/worldbook/types";
import { useWorldbookStore } from "../stores/worldbookStore";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { readTextFile } from "@/platform/native/fs";
import { parsePngMetadata } from "@/utils/pngMetadataReader";
import { isCharacterCard } from "@/tools/llm-chat/services/sillyTavernParser";

const logger = createModuleLogger(
  "st-worldbook-manager/worldbookImportService"
);
const errorHandler = createModuleErrorHandler(
  "st-worldbook-manager/worldbookImportService"
);

/**
 * 导入 SillyTavern 格式的世界书 (从 File 对象)
 */
export async function importSTWorldbook(file: File): Promise<string | null> {
  try {
    if (file.name.endsWith(".png")) {
      const buffer = await file.arrayBuffer();
      const { aioBundle, stCharacter } = await parsePngMetadata(buffer);

      // 1. 优先尝试从 AIO Bundle 提取
      if (
        aioBundle &&
        isAgentExportType(aioBundle.type) &&
        aioBundle.agents?.[0]
      ) {
        const agent = aioBundle.agents[0];
        // 尝试提取内嵌的世界书
        const characterBook =
          (agent as any).character_book || (agent as any).data?.character_book;
        if (characterBook && characterBook.entries) {
          const worldbookStore = useWorldbookStore();
          const name =
            characterBook.metadata?.name ||
            agent.displayName ||
            agent.name ||
            file.name.replace(".png", "");
          return await worldbookStore.importWorldbook(
            name,
            characterBook as STWorldbook
          );
        }
      }

      // 2. 尝试从 ST 角色卡提取
      if (stCharacter && isCharacterCard(stCharacter)) {
        const characterBook =
          stCharacter.character_book || stCharacter.data?.character_book;
        if (characterBook && characterBook.entries) {
          const worldbookStore = useWorldbookStore();
          const name =
            characterBook.metadata?.name ||
            stCharacter.name ||
            file.name.replace(".png", "");
          return await worldbookStore.importWorldbook(
            name,
            characterBook as STWorldbook
          );
        }
      }
      throw new Error(
        "该 PNG 文件不包含有效的 SillyTavern 角色卡或 AIO Bundle 数据"
      );
    }

    const text = await file.text();
    return await importSTWorldbookFromText(text, file.name);
  } catch (error) {
    errorHandler.handle(error as Error, { userMessage: "解析世界书文件失败" });
    return null;
  }
}

/**
 * 导入 SilyTavern 格式的世界书 (从文件路径)
 */
export async function importSTWorldbookFromPath(
  path: string
): Promise<string | null> {
  try {
    const text = await readTextFile(path);
    const fileName = path.split(/[/\\]/).pop() || "未命名世界书";
    return await importSTWorldbookFromText(text, fileName);
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: `读取世界书文件失败: ${path}`,
    });
    return null;
  }
}

/**
 * 内部通用导入逻辑
 */
async function importSTWorldbookFromText(
  text: string,
  fileName: string
): Promise<string | null> {
  const data = JSON.parse(text);

  // 基础验证
  if (!data.entries) {
    throw new Error("无效的世界书格式：缺少 entries 字段");
  }

  const worldbookStore = useWorldbookStore();
  const name = fileName.replace(/\.[^/.]+$/, ""); // 去掉扩展名作为默认名称

  // 规范化数据
  const normalizedData = normalizeWorldbook(data);

  return await worldbookStore.importWorldbook(name, normalizedData);
}

/**
 * 规范化世界书数据，处理 SnakeCase 到 CamelCase 的转换
 * 兼容 SillyTavern V2/V3 格式
 */
export { normalizeWorldbook } from "../../../shared/worldbooks/import";

/**
 * 从 Character Card 数据中提取并保存世界书
 */
export async function extractAndSaveWorldbook(
  cardData: any,
  agentName: string
): Promise<string | null> {
  const characterBook =
    cardData.character_book || cardData.data?.character_book;
  if (
    !characterBook ||
    !characterBook.entries ||
    Object.keys(characterBook.entries).length === 0
  ) {
    return null;
  }

  try {
    const worldbookStore = useWorldbookStore();
    const name =
      characterBook.metadata?.name ||
      characterBook.name ||
      `${agentName} 的专属世界书`;

    // 规范化数据
    const normalizedBook = normalizeWorldbook(characterBook);

    // 检查是否已经存在同名的世界书（可选，目前直接新建）
    return await worldbookStore.importWorldbook(name, normalizedBook);
  } catch (error) {
    logger.warn("从角色卡提取世界书失败", { error });
    return null;
  }
}
