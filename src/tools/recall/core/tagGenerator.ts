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

import { getPureModelId, getProfileId } from "../utils/recallUtils";
import type { TagGenerationConfig } from "../../../shared/recall/types/recall-collection";
import type { TagWithWeight } from "../../../shared/recall/types/recall-entry";
import type { LlmProfile } from "@/types/llm-profiles";

/**
 * 简单的重试执行器（用于 LLM 请求）
 */
async function executeWithRetry<T>(
  task: () => Promise<T>,
  options: {
    requestSettings?: TagGenerationConfig["requestSettings"];
    label?: string;
  } = {}
): Promise<T> {
  const { requestSettings, label = "Task" } = options;
  const maxRetries = requestSettings?.maxRetries ?? 2;
  const retryInterval = requestSettings?.retryInterval ?? 3000;
  const timeout = requestSettings?.timeout ?? 60000;

  let lastError: any = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryInterval));
      }

      return await Promise.race([
        task(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${label} 请求超时`)), timeout)
        ),
      ]);
    } catch (error) {
      lastError = error;
      if (attempt === maxRetries) break;
    }
  }

  throw lastError || new Error(`${label} 失败`);
}

/**
 * 为单个条目生成标签的底层逻辑
 */
export async function performGenerateTags(params: {
  content: string;
  config: TagGenerationConfig;
  profile: LlmProfile;
  sendRequest: (params: any) => Promise<any>;
}) {
  const { content, config, sendRequest } = params;
  const profileId = getProfileId(config.modelId);
  const modelId = getPureModelId(config.modelId);
  const prompt = config.prompt.replace("{content}", content);
  const requestSettings = config.requestSettings;

  const response = await executeWithRetry(
    () =>
      sendRequest({
        profileId,
        modelId,
        stream: false,
        thinkingEnabled: false,
        jsonResult: {
          name: "recall_tags",
          description: "条目的核心标签及权重，按任务要求提取标签",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              tags: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    name: { type: "string" },
                    weight: { type: "number", minimum: 0, maximum: 1 },
                  },
                  required: ["name", "weight"],
                },
              },
            },
            required: ["tags"],
          },
        },
        messages: [{ role: "user", content: prompt }],
        inspectorContext: {
          toolName: "recall",
          purpose: "tag-gen",
        },
        temperature: config.temperature,
        maxTokens: config.maxTokens,
      }),
    {
      requestSettings,
      label: "标签生成",
    }
  );

  let result: unknown;
  try {
    result = JSON.parse(response.content);
  } catch {
    throw new Error("AI 返回格式不正确，请检查提示词配置");
  }
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    Object.keys(result).length !== 1 ||
    !("tags" in result) ||
    !Array.isArray(result.tags)
  ) {
    throw new Error("AI 返回的标签格式无效，请重试或更换模型");
  }
  return result.tags.map((tag: unknown): TagWithWeight => {
    if (
      !tag ||
      typeof tag !== "object" ||
      Array.isArray(tag) ||
      Object.keys(tag).length !== 2 ||
      !("name" in tag) ||
      !("weight" in tag) ||
      typeof tag.name !== "string" ||
      !tag.name.trim() ||
      typeof tag.weight !== "number" ||
      !Number.isFinite(tag.weight) ||
      tag.weight < 0 ||
      tag.weight > 1
    )
      throw new Error("AI 返回的标签名称或权重无效，请重试或更换模型");
    return { name: tag.name.trim(), weight: tag.weight };
  });
}

/**
 * 合并新生成的标签到现有标签中（去重）
 */
export function mergeTags(
  existingTags: TagWithWeight[],
  newTags: TagWithWeight[]
): TagWithWeight[] {
  const existingNames = new Set(existingTags.map((t) => t.name));
  const filteredNew = newTags.filter(
    (t) => t.name && !existingNames.has(t.name)
  );
  return [...existingTags, ...filteredNew];
}
