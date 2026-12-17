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

import { describe, expect, it } from "vitest";
import {
  DEFAULT_METADATA_RULES,
  getMatchedModelProperties,
} from "@/config/model-metadata";
import { resolveAppliedModelGroup } from "../modelMetadataApplication";

describe("Leaderboard model coverage", () => {
  const resolve = (id: string) =>
    getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "openai");

  it("resolves official and hosted model IDs through OpenAI-compatible channels", () => {
    for (const [id, group, vision] of [
      ["meta/muse-wonder-1.0", "Meta", true],
      ["muse-ember-1.0", "Meta", true],
      ["meta-models/Muse-Spark-Open-816B-A42B", "Meta", true],
      ["meta-models/Muse-Glimmer-30B", "Meta", true],
      ["mistralai/mistral-large-4-0", "Mistral", true],
      ["thinkingmachines/Inkling-2-Small-MXFP8", "Thinking Machines", true],
      ["inkling-2-mini:q4_k_m", "Thinking Machines", true],
      ["reflection/Beam-1.0-501B-A23B-NVFP4", "Reflection", false],
      ["baidu/ERNIE-5.5-Flash-Preview-FP8", "Baidu", false],
      ["inclusionAI/Ling-3.1-flash-1019", "InclusionAI", false],
      ["inclusionAI/Ling-3.2-air", "InclusionAI", true],
    ] as const) {
      expect(resolve(id), id).toMatchObject({
        group,
        capabilities: { vision, thinking: true, toolUse: true },
      });
    }
  });

  it("keeps native multimodal input separate from text-only reasoning", () => {
    expect(resolve("muse-wonder-1.0")).toMatchObject({
      contextLength: 1048576,
      capabilities: {
        vision: true,
        audio: true,
        video: true,
        document: true,
        computerUse: true,
        reasoningEffortOptions: [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
        ],
      },
      pricing: { input: 4, output: 20, cacheHitInput: 0.2 },
    });
    expect(resolve("muse-ember-1.0")).toMatchObject({
      maxOutputTokens: 524288,
      pricing: { input: 0.1, output: 0.5, cacheHitInput: 0.004 },
    });
    expect(resolve("muse-spark-open")).toMatchObject({
      capabilities: {
        audio: true,
        video: true,
        reasoningEffortOptions: ["low", "medium", "high", "xhigh"],
      },
    });
    expect(resolve("muse-glimmer:latest")).toMatchObject({
      contextLength: 131072,
      capabilities: { audio: false, video: false },
    });
  });

  it("applies Terra and M3.1 Flash limits and distinct reasoning controls", () => {
    expect(resolve("gpt-6.1-terra")).toMatchObject({
      contextLength: 1050000,
      maxOutputTokens: 128000,
      pricing: { input: 1, output: 5, cacheHitInput: 0.05 },
      capabilities: {
        thinkingConfigType: "effort",
        reasoningEffortOptions: [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
        ],
      },
    });
    expect(resolve("minimax/MiniMax-M3.1-Flash")).toMatchObject({
      group: "MiniMax",
      contextLength: 1000000,
      maxOutputTokens: 524288,
      pricing: { input: 0.15, output: 0.6, cacheHitInput: 0.015 },
      capabilities: {
        video: true,
        audio: false,
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
      },
    });
    expect(resolve("MiniMax-M3")).toMatchObject({
      capabilities: { thinkingConfigType: "switch" },
    });
  });

  it.each(["minimax-m4", "minimax/MiniMax-M4"])(
    "enables image tool follow-ups when importing %s",
    (id) => {
      expect(resolve(id)).toMatchObject({
        group: "MiniMax",
        capabilities: { vision: true, toolUse: true },
      });
    }
  );

  it("uses the requested Bedrock region and Solar billing variant", () => {
    for (const id of [
      "ergo-1.0",
      "amazon.ergo-1.0",
      "global.amazon.ergo-1.0",
    ]) {
      expect(resolve(id), id).toMatchObject({
        group: "Amazon",
        maxOutputTokens: 131072,
        releaseDate: "2026-12-01",
        capabilities: { vision: false, audio: false, video: false },
        pricing: { input: 1, output: 3, cacheHitInput: 0.03 },
      });
    }
    expect(resolve("us.amazon.ergo-1.0")).toMatchObject({
      pricing: { input: 1.1, output: 3.3, cacheHitInput: 0.033 },
    });
    for (const id of ["solar-pro-4", "upstage/solar-pro-4-260806"]) {
      expect(resolve(id), id).toMatchObject({
        group: "Upstage",
        contextLength: 512000,
        pricing: { input: 0.15, output: 0.6, cacheHitInput: 0.03 },
      });
    }
    for (const id of [
      "solar-pro-4-contributor",
      "solar-pro-4-260806-contributor",
    ]) {
      expect(resolve(id), id).toMatchObject({
        group: "Upstage",
        pricing: { input: 0.09, output: 0.36, cacheHitInput: 0.018 },
      });
    }
  });

  it("keeps API limits and sampling billing qualifiers visible", () => {
    expect(resolve("mistral-large")).toMatchObject({
      group: "Mistral",
      pricing: { input: 0.7, output: 2.1, cacheHitInput: 0.07 },
    });
    expect(resolve("thinkingmachines/Inkling-2-Small")).toMatchObject({
      pricing: { input: 0.3, output: 1, cacheHitInput: 0.03 },
      releaseDate: "2026-11-05",
    });
    const mini = resolve("thinkingmachines/Inkling-2-Mini");
    expect(mini?.contextLength).toBe(1048576);
    expect(mini?.pricing?.input).toBeUndefined();
    expect(mini?.pricing?.output).toBeUndefined();
  });
});

describe("December Google model catalog", () => {
  it.each([
    {
      id: "gemini-4-carbon",
      input: 4,
      output: 20,
      cache: 0.2,
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gemini-4-neon",
      input: 3,
      output: 15,
      cache: 0.15,
      efforts: ["low", "medium", "high", "xhigh"],
    },
    {
      id: "gemini-4-hydrogen",
      input: 1.5,
      output: 7.5,
      cache: 0.075,
      efforts: ["low", "medium", "high", "xhigh"],
    },
  ])("applies $id pricing and supported thinking levels", (model) => {
    for (const provider of ["google", "openai"]) {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, model.id, provider)
      ).toMatchObject({
        group: "Gemini 4",
        icon: "/model-icons/gemini-color.svg",
        tokenizer: "gemini",
        contextLength: 1048576,
        maxOutputTokens: 65536,
        knowledgeCutoff: "2026-03",
        pricing: {
          input: model.input,
          output: model.output,
          cacheHitInput: model.cache,
          unit: "USD",
        },
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          toolUse: true,
          computerUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: model.efforts,
        },
      });
    }
  });

  it.each([
    {
      id: "gemini-4-carbon-cyber-permissive",
      group: "Gemini 4",
      input: 4,
      output: 20,
      cache: 0.2,
      computerUse: false,
    },
    {
      id: "gemini-4-neon-cyber-permissive",
      group: "Gemini 4",
      input: 3,
      output: 15,
      cache: 0.15,
      computerUse: true,
    },
    {
      id: "gemini-3.8-flash-cyber",
      group: "Gemini 3",
      input: 1.5,
      output: 7.5,
      cache: 0.15,
      computerUse: false,
    },
  ])("keeps $id cyber pricing and capabilities distinct", (model) => {
    expect(
      getMatchedModelProperties(DEFAULT_METADATA_RULES, model.id, "openai")
    ).toMatchObject({
      group: model.group,
      contextLength: 1048576,
      maxOutputTokens: 65536,
      pricing: {
        input: model.input,
        output: model.output,
        cacheHitInput: model.cache,
      },
      capabilities: {
        computerUse: model.computerUse,
        thinking: true,
        toolUse: true,
      },
    });
  });

  it("materializes Nano Banana 2.1 image options and modality limits", () => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-nano-banana-2.1",
      "openai"
    );
    expect(metadata).toMatchObject({
      group: "Gemini",
      contextLength: 131072,
      maxOutputTokens: 32768,
      pricing: { input: 1.5, output: 7.5, cacheHitInput: 0.15, unit: "USD" },
      capabilities: {
        vision: true,
        video: true,
        audio: false,
        document: true,
        imageGeneration: true,
        iterativeRefinement: true,
        webSearch: true,
        toolUse: false,
        jsonOutput: false,
      },
      mediaGenParams: {
        geminiImageConfig: {
          defaultImageSize: "1K",
          defaultAspectRatio: "1:1",
        },
        seed: { supported: false },
      },
    });
    const config = metadata?.mediaGenParams?.geminiImageConfig;
    expect(config?.imageSizes?.map((option) => option.value)).toEqual([
      "1K",
      "2K",
      "4K",
    ]);
    expect(config?.aspectRatios.map((option) => option.value)).toEqual([
      "1:1",
      "16:9",
      "9:16",
      "4:3",
      "3:4",
      "3:2",
      "2:3",
      "4:5",
      "5:4",
      "21:9",
      "1:4",
      "4:1",
      "1:8",
      "8:1",
    ]);
  });

  it("overrides generic Gemini thinking and structured output for 3.8 Live", () => {
    expect(
      getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        "gemini-3.8-live",
        "openai"
      )
    ).toMatchObject({
      group: "Gemini 3",
      contextLength: 131072,
      maxOutputTokens: 65536,
      pricing: { input: 0.75, output: 4.5, unit: "USD" },
      capabilities: {
        audio: true,
        audioGeneration: true,
        video: true,
        videoGeneration: true,
        toolUse: true,
        webSearch: true,
        thinking: false,
        thinkingConfigType: "none",
        jsonOutput: false,
        document: false,
      },
    });
  });

  it.each(["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"])(
    "applies %s speech limits without treating count prices as chat tokens",
    (id) => {
      const metadata = getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        id,
        "openai"
      );
      expect(metadata).toMatchObject({
        group: "Gemini 3",
        contextLength: 8192,
        maxOutputTokens: 16384,
        releaseDate: "2026-10-28",
        capabilities: {
          audioGeneration: true,
          vision: false,
          video: false,
          document: false,
          toolUse: false,
          jsonOutput: false,
          thinking: false,
        },
        features: { streaming: true },
        pricing: { unit: "USD" },
      });
      expect(metadata?.pricing?.input).toBeUndefined();
      expect(metadata?.pricing?.output).toBeUndefined();
    }
  );

  it.each([
    { id: "gemini-omni-1.2-flash", output: 260640, deprecated: false },
    { id: "gemini-omni-1.1-flash-preview", output: 57920, deprecated: true },
  ])("applies $id video limits and lifecycle", (model) => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      model.id,
      "openai"
    );
    expect(metadata).toMatchObject({
      group: "Gemini",
      contextLength: 131072,
      maxOutputTokens: model.output,
      deprecated: model.deprecated,
      pricing: { input: 1.5, output: 9, unit: "USD" },
      capabilities: {
        vision: true,
        video: true,
        videoGeneration: true,
        thinking: true,
        audio: false,
        document: false,
        toolUse: false,
        jsonOutput: false,
      },
    });
    if (!model.deprecated) {
      expect(metadata?.mediaGenParams).toMatchObject({
        duration: { supported: true, min: 3, max: 15 },
        aspectRatioMode: {
          ratios: [
            { label: "16:9 (横屏)", value: "16:9" },
            { label: "9:16 (竖屏)", value: "9:16" },
          ],
          resolutions: ["360p", "720p", "1080p", "4k"].map((value) => ({
            label: value,
            value,
          })),
        },
      });
    }
  });

  it.each(["gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash"])(
    "keeps %s current introductory pricing",
    (id) => {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "google")?.pricing
      ).toMatchObject({
        input: 0.75,
        output: 3.75,
        cacheHitInput: 0.075,
        unit: "USD",
      });
    }
  );
});

describe("resolveAppliedModelGroup", () => {
  it("prefers model metadata over an OpenAI-compatible channel group", () => {
    const claudeMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "claude-sonnet-4",
      "openai"
    );
    const geminiMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-2.5-pro",
      "openai"
    );
    const futureGeminiMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-3.8-flash",
      "openai"
    );
    const multiDigitGeminiMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-3.20-flash",
      "openai"
    );
    const nextMajorGeminiMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-5.1-flash",
      "openai"
    );

    expect(resolveAppliedModelGroup("OpenAI", claudeMetadata?.group)).toBe(
      "Claude 4"
    );
    expect(resolveAppliedModelGroup("OpenAI", geminiMetadata?.group)).toBe(
      "Gemini 2"
    );
    expect(
      resolveAppliedModelGroup("OpenAI", futureGeminiMetadata?.group)
    ).toBe("Gemini 3");
    expect(
      resolveAppliedModelGroup("OpenAI", multiDigitGeminiMetadata?.group)
    ).toBe("Gemini 3");
    expect(
      resolveAppliedModelGroup("OpenAI", nextMajorGeminiMetadata?.group)
    ).toBe("Gemini");
    expect(futureGeminiMetadata?.icon).toBe(`/model-icons/gemini-color.svg`);
  });

  it("keeps the source group when no metadata group matches", () => {
    expect(resolveAppliedModelGroup("Other", undefined)).toBe("Other");
  });
});

describe("current vendor model metadata", () => {
  it("uses Opus 5.5 adaptive effort and its own release metadata", () => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "claude-opus-5-5",
      "anthropic"
    );
    expect(metadata).toMatchObject({
      group: "Claude 5",
      contextLength: 1000000,
      maxOutputTokens: 128000,
      releaseDate: "2026-09-22",
      knowledgeCutoff: "2026-06",
      pricing: { input: 4, output: 20, cacheHitInput: 0.2, unit: "USD" },
      capabilities: {
        thinking: true,
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
      },
    });
    expect(metadata?.notBeforeRetirementDate).toBeUndefined();
    const previous = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "claude-opus-5-20260609",
      "anthropic"
    );
    expect(previous).toMatchObject({
      releaseDate: "2026-06-09",
      notBeforeRetirementDate: "2027-06-09",
    });
  });
  it.each(["google", "openai"])(
    "applies Gemini 4 Argon limits and thinking levels through %s",
    (provider) => {
      const metadata = getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        "gemini-4-argon",
        provider
      );

      expect(metadata).toMatchObject({
        group: "Gemini 4",
        icon: "/model-icons/gemini-color.svg",
        tokenizer: "gemini",
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: { input: 4, output: 20, cacheHitInput: 0.2, unit: "USD" },
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          document: true,
          toolUse: true,
          webSearch: true,
          fileSearch: true,
          codeExecution: true,
          computerUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high"],
        },
      });
    }
  );

  it("classifies the latest Claude Fable route without requiring a fixed suffix", () => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "claude-fable-5-1",
      "anthropic"
    );

    expect(metadata).toMatchObject({
      group: "Claude 5",
      icon: "/model-icons/claude-color.svg",
      tokenizer: "gpt4o",
      capabilities: { thinking: true, toolUse: true, vision: true },
    });
  });

  it("exposes Gemini transcription models as audio-capable models", () => {
    const fileMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-3.5-transcribe",
      "google"
    );
    const liveMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gemini-3.5-transcribe-live",
      "google"
    );

    expect(fileMetadata).toMatchObject({
      group: "Gemini 3",
      capabilities: { audio: true },
      features: { audio: true },
    });
    expect(liveMetadata).toMatchObject({
      group: "Gemini 3",
      capabilities: { audio: true },
      features: { audio: true, streaming: true },
    });
  });

  it("classifies the current Agnes text and media model routes", () => {
    const textMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "agnes-3.0-flash",
      "agnes-ai"
    );
    const imageMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "agnes-image-2.5-flash",
      "agnes-ai"
    );
    const videoMetadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "agnes-video-2.5-flash",
      "agnes-ai"
    );

    expect(textMetadata).toMatchObject({
      group: "Agnes AI",
      capabilities: { vision: true, thinking: true, toolUse: true },
    });
    expect(imageMetadata).toMatchObject({
      group: "Agnes AI",
      capabilities: { imageGeneration: true, iterativeRefinement: true },
    });
    expect(videoMetadata).toMatchObject({
      group: "Agnes AI",
      capabilities: { videoGeneration: true },
    });
  });

  it("records Agnes 2.5 Flash vision and current context limits", () => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "agnes-2.5-flash",
      "agnes-ai"
    );

    expect(metadata).toMatchObject({
      group: "Agnes AI",
      contextLength: 512000,
      maxOutputTokens: 65536,
      capabilities: { vision: true, thinking: true, toolUse: true },
      features: { vision: true, streaming: true, functionCalling: true },
    });
  });
});

describe("current OpenAI model metadata", () => {
  it.each([
    {
      id: "gpt-6.3-astra",
      input: 8,
      output: 40,
      cached: 0.4,
      cutoff: "2026-05-18",
      release: "2026-12-11",
    },
    {
      id: "gpt-6.2-astra",
      input: 8,
      output: 40,
      cached: 0.4,
      cutoff: "2026-05-18",
      release: "2026-11-17",
      snapshot: "gpt-6.2-astra-2026-11-17",
    },
    {
      id: "gpt-6.2-sol",
      input: 2,
      output: 10,
      cached: 0.1,
      cutoff: "2026-06-01",
      release: "2026-11-17",
      snapshot: "gpt-6.2-sol-2026-11-17",
    },
  ])("applies GPT-6 specs to $id and supported snapshots", (model) => {
    for (const id of model.snapshot ? [model.id, model.snapshot] : [model.id]) {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "openai")
      ).toMatchObject({
        group: "OpenAI",
        contextLength: 1050000,
        maxInputTokens: 922000,
        maxOutputTokens: 128000,
        releaseDate: model.release,
        knowledgeCutoff: model.cutoff,
        pricing: {
          input: model.input,
          output: model.output,
          cacheHitInput: model.cached,
          unit: "USD",
        },
        capabilities: {
          vision: true,
          toolUse: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
        },
      });
    }
  });

  it("enables audio and video input for GPT-6.3 Astra and its dated snapshots", () => {
    for (const id of ["gpt-6.3-astra", "gpt-6.3-astra-2026-12-11"]) {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "openai")
      ).toMatchObject({
        capabilities: { audio: true, video: true },
        protocolPreferences: { chat: ["openai-responses"] },
      });
    }
  });

  it("uses the Responses route and healthcare pricing for GPT-6.3 Astra Healthcare", () => {
    expect(
      getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        "gpt-6.3-astra-healthcare",
        "openai"
      )
    ).toMatchObject({
      protocolPreferences: { chat: ["openai-responses"] },
      pricing: {
        input: 8,
        output: 40,
        cacheHitInput: 0.4,
        note: expect.stringContaining("2026-12-31"),
      },
    });
  });

  it("keeps GPT-6.2 specific prices scoped to the actual version", () => {
    expect(
      getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        "gpt-6x2-astra",
        "openai"
      )?.pricing
    ).toBeUndefined();
  });

  it("applies GPT-6.1 Sol limits and supported reasoning efforts", () => {
    const metadata = getMatchedModelProperties(
      DEFAULT_METADATA_RULES,
      "gpt-6.1-sol",
      "openai"
    );

    expect(metadata).toMatchObject({
      group: "OpenAI",
      tokenizer: "gpt4o",
      contextLength: 1050000,
      maxOutputTokens: 128000,
      pricing: { input: 2, output: 10, cacheHitInput: 0.1, unit: "USD" },
      releaseDate: "2026-09-29",
      knowledgeCutoff: "2026-04-30",
      capabilities: {
        vision: true,
        toolUse: true,
        computerUse: true,
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
      },
    });
  });

  it.each([
    {
      id: "gpt-6-astra",
      input: 10,
      output: 50,
      cacheHitInput: 1,
      cutoff: "2026-04-30",
      release: "2026-09-03",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      id: "gpt-6-sol",
      input: 2,
      output: 10,
      cacheHitInput: 0.2,
      cutoff: "2026-04-20",
      release: "2026-09-22",
      efforts: ["none", "low", "medium", "high", "xhigh", "max"],
    },
    {
      id: "gpt-6-luna",
      input: 0.1,
      output: 0.5,
      cacheHitInput: 0.01,
      cutoff: "2026-05-18",
      release: "2026-09-22",
      efforts: ["none", "low", "medium", "high", "xhigh", "max"],
    },
  ])(
    "applies independently verified specs for $id",
    ({ id, input, output, cacheHitInput, cutoff, release, efforts }) => {
      const metadata = getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        id,
        "openai"
      );

      expect(metadata).toMatchObject({
        group: "OpenAI",
        icon: "/model-icons/openai.svg",
        tokenizer: "gpt4o",
        contextLength: 1050000,
        maxInputTokens: 922000,
        maxOutputTokens: 128000,
        pricing: { input, output, cacheHitInput, unit: "USD" },
        knowledgeCutoff: cutoff,
        releaseDate: release,
        capabilities: {
          vision: true,
          toolUse: true,
          computerUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: efforts,
        },
      });
    }
  );
});

describe("December 2026 vendor metadata", () => {
  it("keeps Claude version prices distinct after merging family rules", () => {
    for (const family of ["fable", "mythos"]) {
      const v52 = getMatchedModelProperties(
        DEFAULT_METADATA_RULES,
        `claude-${family}-5-2-20261109`,
        "anthropic"
      );
      expect(v52).toMatchObject({
        group: "Claude 5",
        contextLength: 1000000,
        maxOutputTokens: 128000,
        releaseDate: "2026-11-09",
        knowledgeCutoff: "2026-06",
        notBeforeRetirementDate: "2027-11-09",
        pricing: { input: 8, output: 40, cacheHitInput: 0.2, unit: "USD" },
        capabilities: {
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
        },
      });
      for (const [id, cached] of [
        [`claude-${family}-5`, 1],
        [`claude-${family}-5-1`, 0.25],
      ] as const) {
        expect(
          getMatchedModelProperties(DEFAULT_METADATA_RULES, id)?.pricing
        ).toMatchObject({
          input: 10,
          output: 50,
          cacheHitInput: cached,
          unit: "USD",
        });
      }
    }
    expect(
      getMatchedModelProperties(DEFAULT_METADATA_RULES, "claude-haiku-5-5")
    ).toMatchObject({
      contextLength: 1000000,
      maxOutputTokens: 128000,
      releaseDate: "2026-10-07",
      pricing: { input: 0.1, output: 0.5, cacheHitInput: 0.01, unit: "USD" },
      capabilities: { thinkingConfigType: "effort" },
    });
    expect(
      getMatchedModelProperties(DEFAULT_METADATA_RULES, "claude-sonnet-5-5")
        ?.pricing
    ).toMatchObject({ input: 2, output: 10, cacheHitInput: 0.1, unit: "USD" });
  });

  it("applies Qwen4 and Kimi K3.1 capabilities through compatible channels", () => {
    for (const id of ["qwen4-max", "qwen/qwen4-max-preview"]) {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "openai")
      ).toMatchObject({
        group: "Qwen4",
        contextLength: 1000000,
        maxInputTokens: 983616,
        maxOutputTokens: 262144,
        pricing: { input: 10, output: 30, unit: "CNY" },
        capabilities: {
          vision: true,
          video: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "xhigh"],
        },
      });
    }
    expect(
      getMatchedModelProperties(DEFAULT_METADATA_RULES, "qwen4-max-preview")
    ).toMatchObject({ deprecated: true });
    for (const id of [
      "kimi-k3",
      "kimi-k3.1-pro",
      "moonshotai/kimi-k3.1-pro-highspeed",
    ]) {
      expect(
        getMatchedModelProperties(DEFAULT_METADATA_RULES, id, "openai")
      ).toMatchObject({
        group: "Kimi",
        contextLength: 1048576,
        maxOutputTokens: 1048576,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          jsonOutput: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
        },
      });
    }
  });
});
