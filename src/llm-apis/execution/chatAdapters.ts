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

import { executeSunoMusic } from "../adapters/suno-newapi/executor";
import { executeMinimaxMusic } from "../adapters/minimax-music/executor";
import { executeOpenAiTranscription } from "../adapters/openai/transcription-executor";
import { executeOpenAiVideo } from "../adapters/openai/video-executor";
import { executeGeminiVideo } from "../adapters/gemini/video-executor";
import { executeOpenAiImage } from "../adapters/openai/image-executor";
import { executeOpenAiAudio } from "../adapters/openai/audio-executor";
import { executeGeminiImage } from "../adapters/gemini/image-executor";
import { executeSiliconFlowImage } from "../adapters/siliconflow/image-executor";
import { executeDecision } from "../adapters/decision-executor";
import { executeRerank } from "../adapters/rerank-executor";
import type { LlmAdapter } from "../adapters/types";
import type { ChatAdapterPorts } from "./chatAdapterPorts";
import { executeOpenAiChat } from "../adapters/openai/chat-executor";
import { executeOpenAiResponses } from "../adapters/openai/responses-executor";
import { executeGeminiChat } from "../adapters/gemini/chat-executor";
import { executeClaudeChat } from "../adapters/anthropic/chat-executor";
import { executeCohereChat } from "../adapters/cohere/chat-executor";
import { executeVertexAiGemini } from "../adapters/vertexai/google-executor";
import { executeVertexAiClaude } from "../adapters/vertexai/anthropic-executor";
import { detectPublisher } from "../adapters/vertexai/utils";
import { prepareAzureOpenAiProfile } from "../adapters/azure/utils";
import { normalizeDeepSeekChatOptions } from "../adapters/deepseek/chat-options";
import { createOpenAiHeaders } from "../adapters/openai/headers";

export function createChatAdapters(
  ports: ChatAdapterPorts
): Record<string, LlmAdapter | undefined> {
  const rerank: NonNullable<LlmAdapter["rerank"]> = (profile, options) =>
    executeRerank(profile, options, ports);
  const decision: NonNullable<LlmAdapter["decision"]> = (profile, options) =>
    executeDecision(profile, options, ports);
  const openai: LlmAdapter = {
    video: (profile, options) => executeOpenAiVideo(profile, options, ports),
    image: (profile, options) => executeOpenAiImage(profile, options, ports),
    audio: (profile, options) => executeOpenAiAudio(profile, options, ports),
    transcribe: (profile, options) =>
      executeOpenAiTranscription(profile, options, ports),
    rerank,
    chat: (profile, options) =>
      executeOpenAiChat(profile, options, {
        transport: ports.transport,
        buildHeaders: (value, id) =>
          createOpenAiHeaders(value, id, ports.resolveCustomHeaders),
      }),
  };
  const adapters: Record<string, LlmAdapter | undefined> = Object.fromEntries(
    [
      "openai",
      "openai-compatible",
      "groq",
      "mistral",
      "perplexity",
      "together",
      "openrouter",
      "ollama",
      "lmstudio",
      "vllm",
      "volcengine",
      "dashscope",
      "zhipu",
      "moonshot",
      "siliconflow",
      "xai",
      "audiocpp",
      "new-api",
      "fireworks",
      "deepinfra",
      "huggingface",
      "modelscope",
      "vcp",
      "sub2api",
      "aggregate-compatible",
      "opencode-go",
    ].map((provider) => [provider, openai])
  );
  adapters.siliconflow = {
    ...openai,
    image: (profile, options) =>
      executeSiliconFlowImage(profile, options, ports),
  };
  adapters.xai = {
    ...openai,
    image: (profile, options) =>
      executeOpenAiImage(
        profile,
        { ...options, quality: undefined, size: undefined, style: undefined },
        ports
      ),
  };
  adapters.openrouter = { ...openai, decision };
  adapters["suno-newapi"] = {
    chat: async () => ({content:"Suno 仅支持音乐生成，请在媒体工具中使用。"}),
    audio: (profile,options) => executeSunoMusic(profile,options,ports),
  };
  adapters["minimax-music"] = {
    chat: async () => ({content:"MiniMax Music 仅支持音乐和歌词生成，请在媒体工具中使用。"}),
    audio: (profile,options) => executeMinimaxMusic(profile,options,ports),
  };
  adapters.typesafe = {
    decision,
    chat: async () => {
      throw new Error("该模型使用结构化决策协议，请配置决策用途");
    },
  };
  adapters["openai-responses"] = {
    ...openai,
    image: (profile, options) =>
      executeOpenAiResponses(
        profile,
        options as import("../types").LlmRequestOptions,
        ports
      ),
    chat: (profile, options) => executeOpenAiResponses(profile, options, ports),
  };
  adapters.gemini = {
    video: (profile, options) => executeGeminiVideo(profile, options, ports),
    image: (profile, options) => executeGeminiImage(profile, options, ports),
    audio: (profile, options) =>
      executeGeminiChat(
        profile,
        options as import("../types").LlmRequestOptions,
        ports
      ),
    chat: (profile, options) => executeGeminiChat(profile, options, ports),
  };
  adapters.claude = {
    chat: (profile, options) => executeClaudeChat(profile, options, ports),
  };
  adapters.cohere = {
    rerank,
    chat: (profile, options) => executeCohereChat(profile, options, ports),
  };
  adapters.azure = {
    chat: (profile, options) =>
      openai.chat(prepareAzureOpenAiProfile(profile, "chat"), options),
  };
  adapters.deepseek = {
    chat: (profile, options) =>
      openai.chat(profile, normalizeDeepSeekChatOptions(options)),
  };
  adapters.vertexai = {
    chat: (profile, options) =>
      detectPublisher(options.modelId) === "google"
        ? executeVertexAiGemini(profile, options, ports)
        : executeVertexAiClaude(profile, options, ports),
  };
  return adapters;
}
