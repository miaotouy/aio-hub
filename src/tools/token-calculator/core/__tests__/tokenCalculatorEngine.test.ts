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

import { beforeEach, describe, it, expect, vi } from "vitest";

const { fromPreTrainedMock } = vi.hoisted(() => ({
  fromPreTrainedMock: vi.fn(),
}));

vi.mock("@lenml/tokenizers", () => ({
  TokenizerLoader: { fromPreTrained: fromPreTrainedMock },
}));
import { TokenCalculatorEngine } from "../../../../shared/tokenizers/token-calculator-engine";
import type { TokenizerProfile } from "../../../../shared/tokenizers/tokenizer-profile";
import { getSerializableBuiltinProfiles } from "../../../../shared/tokenizers/builtin-tokenizer-index";
import { applyBuiltinTokenizerOverrides } from "../../../../shared/tokenizers/registry-snapshot";

function createProfile(
  overrides: Partial<TokenizerProfile> = {}
): TokenizerProfile {
  return {
    id: "test-profile",
    name: "Test Profile",
    version: "1.0.0",
    description: "A test tokenizer",
    modelPatterns: ["^test-model$"],
    source: {
      type: "bundled",
      assetId: "@test/tokenizer",
    },
    confidence: "exact",
    ...overrides,
  };
}

describe("TokenCalculatorEngine", () => {
  beforeEach(() => {
    fromPreTrainedMock.mockReset();
  });

  it("空文本应返回 0 且不标记为估算", async () => {
    const engine = new TokenCalculatorEngine();

    const result = await engine.calculateTokens("", "test-model");

    expect(result).toEqual({
      count: 0,
      rawCount: 0,
      isEstimated: false,
      tokenizerName: "none",
    });
  });

  it("未命中 profile 时应使用字符级估算", async () => {
    const engine = new TokenCalculatorEngine();

    const result = await engine.calculateTokens("你好abc!", "unknown-model");

    expect(result.count).toBe(4);
    expect(result.rawCount).toBe(4);
    expect(result.isEstimated).toBe(true);
    expect(result.tokenizerName).toBe("estimator");
    expect(result.tokenizerConfidence).toBe("estimated");
  });

  it("应按用户规则优先解析 profile", () => {
    const engine = new TokenCalculatorEngine();
    const lowProfile = createProfile({
      id: "pattern-profile",
      modelPatterns: ["model"],
    });
    const highProfile = createProfile({
      id: "rule-profile",
      modelPatterns: [],
    });

    engine.setRegistry({
      profiles: [lowProfile, highProfile],
      rules: [
        {
          id: "override",
          pattern: "model",
          profileId: "rule-profile",
          priority: 100,
        },
      ],
    });

    expect(engine.resolveProfile("test-model")?.profile.id).toBe(
      "rule-profile"
    );
  });

  it("禁用的 profile 不应被自动匹配", async () => {
    const engine = new TokenCalculatorEngine();
    engine.setRegistry({
      profiles: [createProfile({ enabled: false })],
      rules: [],
    });

    const result = await engine.calculateTokens("hello world", "test-model");

    expect(result.isEstimated).toBe(true);
    expect(result.tokenizerName).toBe("estimator");
  });

  it("应使用 profile 资产实例化 tokenizer 并应用 calibration", async () => {
    const engine = new TokenCalculatorEngine();
    const profile = createProfile({
      calibration: {
        multiplier: 2,
        fixedOverhead: 1,
      },
    });
    const encode = vi.fn(() => [101, 102, 103, 104]);

    engine.setRegistry({
      profiles: [profile],
      rules: [],
    });
    fromPreTrainedMock.mockReturnValue({ encode });
    engine.setProfileDataFetcher(async () => ({
      tokenizerJSON: "{}",
      tokenizerConfigJSON: "{}",
    }));

    const result = await engine.calculateTokens("hello", "test-model");

    expect(encode).toHaveBeenCalledWith("hello", undefined, {
      add_special_tokens: true,
    });
    expect(result.count).toBe(9);
    expect(result.rawCount).toBe(4);
    expect(result.isEstimated).toBe(false);
    expect(result.tokenizerName).toBe(profile.id);
    expect(result.tokenizerProfileId).toBe(profile.id);
    expect(result.appliedCalibration).toEqual(profile.calibration);
  });

  it("reuses successful text counts across builds and models while preserving match confidence", async () => {
    const engine = new TokenCalculatorEngine();
    const encode = vi.fn(() => [1, 2]);
    engine.setRegistry({
      profiles: getSerializableBuiltinProfiles(),
      rules: [],
    });
    engine.setProfileDataFetcher(async () => ({ tokenizerJSON: "{}" }));
    fromPreTrainedMock.mockReturnValue({ encode });

    const results = await Promise.all([
      engine.calculateTokens("history", "gpt-4o"),
      engine.calculateTokens("history", "unknown-model"),
    ]);
    expect(results[0]).toMatchObject({ count: 2, isEstimated: false });
    expect(results[1]).toMatchObject({ count: 2, isEstimated: true });
    expect(
      await engine.calculateTokensByTokenizer("history", "gpt4o")
    ).toMatchObject({ count: 2, isEstimated: false });
    expect(encode).toHaveBeenCalledTimes(1);

    const calibrated = getSerializableBuiltinProfiles().map((profile) =>
      profile.id === "gpt4o"
        ? { ...profile, calibration: { multiplier: 3, fixedOverhead: 1 } }
        : profile
    );
    encode.mockReturnValue([1, 2, 3]);
    engine.setRegistry({ profiles: calibrated, rules: [] });
    expect(await engine.calculateTokens("history", "gpt-4o")).toMatchObject({
      count: 10,
      rawCount: 3,
    });
    expect(encode).toHaveBeenCalledTimes(2);

    engine.clearCache();
    await engine.calculateTokens("history", "gpt-4o");
    expect(encode).toHaveBeenCalledTimes(3);
  });

  it("retries failed encodings and separates counts from different tokenizer profiles", async () => {
    const engine = new TokenCalculatorEngine();
    const encode = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("temporary failure");
      })
      .mockReturnValue([1, 2]);
    engine.setRegistry({
      profiles: [createProfile(), createProfile({ id: "other" })],
      rules: [],
    });
    engine.setProfileDataFetcher(async () => ({ tokenizerJSON: "{}" }));
    fromPreTrainedMock.mockReturnValue({ encode });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await engine.calculateTokens("history", "test-model")
      ).toMatchObject({ tokenizerName: "estimator" });
      expect(
        await engine.calculateTokens("history", "test-model")
      ).toMatchObject({ count: 2, tokenizerProfileId: "test-profile" });
      encode.mockReturnValue([1, 2, 3]);
      expect(
        await engine.calculateTokens("history", "test-model", "other")
      ).toMatchObject({ count: 3, tokenizerProfileId: "other" });
      expect(
        await engine.calculateTokens("history", "test-model")
      ).toMatchObject({ count: 2, tokenizerProfileId: "test-profile" });
      expect(encode).toHaveBeenCalledTimes(3);
    } finally {
      error.mockRestore();
    }
  });

  it("旧内置绑定和未知模型使用 OpenAI 估算，用户资产与显式规则继续优先", async () => {
    const engine = new TokenCalculatorEngine();
    const profiles = applyBuiltinTokenizerOverrides(
      getSerializableBuiltinProfiles(),
      {
        claude: { calibration: { multiplier: 99 } },
        deepseek_v3: { calibration: { multiplier: 2 } },
      }
    );
    engine.setRegistry({ profiles, rules: [] });
    engine.setProfileDataFetcher(async () => ({ tokenizerJSON: "{}" }));
    fromPreTrainedMock.mockReturnValue({ encode: () => [1, 2] });
    for (const id of ["claude", "gpt4", "llama3_2", "qwen3"]) {
      expect(
        await engine.calculateTokens("hello", "custom-model", id)
      ).toMatchObject({
        count: 2,
        isEstimated: true,
        tokenizerProfileId: "gpt4o",
        tokenizerConfidence: "estimated",
      });
      expect(
        await engine.calculateTokensByTokenizer("hello", id)
      ).toMatchObject({
        count: 2,
        isEstimated: true,
        tokenizerProfileId: "gpt4o",
      });
    }
    expect(
      await engine.calculateTokens("hello", "unknown-model")
    ).toMatchObject({
      count: 2,
      isEstimated: true,
      tokenizerProfileId: "gpt4o",
    });
    expect(
      await engine.calculateTokens("hello", "gemini-latest")
    ).toMatchObject({
      isEstimated: true,
      tokenizerConfidence: "close",
      tokenizerProfileId: "gemini",
    });
    expect(
      await engine.calculateTokens("hello", "deepseek-chat", "deepseek_v3")
    ).toMatchObject({
      count: 4,
      isEstimated: true,
      tokenizerProfileId: "deepseek",
    });
    expect(await engine.calculateTokens("hello", "gpt-4.1-mini")).toMatchObject(
      {
        count: 2,
        isEstimated: false,
        tokenizerConfidence: "exact",
      }
    );
    const imported = createProfile({
      id: "user.claude",
      modelPatterns: ["^claude-"],
    });
    engine.setRegistry({ profiles: [...profiles, imported], rules: [] });
    expect(engine.resolveProfile("claude-opus")?.profile.id).toBe(imported.id);
    engine.setRegistry({
      profiles: [...profiles, imported],
      rules: [{ id: "legacy", pattern: "claude", profileId: "claude" }],
    });
    expect(engine.resolveProfile("claude-opus")?.profile.id).toBe("gpt4o");
    engine.setRegistry({
      profiles: [...profiles, imported],
      rules: [{ id: "custom", pattern: "claude", profileId: imported.id }],
    });
    expect(
      engine.resolveProfile("claude-opus", undefined, "claude")?.profile.id
    ).toBe(imported.id);
    engine.setRegistry({
      profiles: profiles.map((p) => ({ ...p, enabled: p.id !== "gpt4o" })),
      rules: [],
    });
    expect(await engine.calculateTokens("hello", "claude-opus")).toMatchObject({
      isEstimated: true,
      tokenizerName: "estimator",
    });
  });

  it("词表加载失败时先用 OpenAI，OpenAI 也失败后使用字符估算", async () => {
    const engine = new TokenCalculatorEngine();
    engine.setRegistry({
      profiles: getSerializableBuiltinProfiles(),
      rules: [],
    });
    engine.setProfileDataFetcher(async (id) => {
      if (id === "gemini") throw new Error("unavailable");
      return { tokenizerJSON: "{}" };
    });
    fromPreTrainedMock.mockReturnValue({ encode: () => [1, 2] });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await engine.calculateTokens("hello", "gemini-pro")).toMatchObject(
        {
          count: 2,
          isEstimated: true,
          tokenizerProfileId: "gpt4o",
          tokenizerConfidence: "estimated",
        }
      );
      engine.setProfileDataFetcher(async () => {
        throw new Error("unavailable");
      });
      expect(await engine.calculateTokens("hello", "gemini-pro")).toMatchObject(
        {
          count: 2,
          isEstimated: true,
          tokenizerName: "estimator",
        }
      );
    } finally {
      error.mockRestore();
    }
  });

  it("应缓存同一个 profile 的 tokenizer 实例", async () => {
    const engine = new TokenCalculatorEngine();
    const profile = createProfile();
    fromPreTrainedMock.mockReturnValue({ encode: () => [1] });

    engine.setRegistry({
      profiles: [profile],
      rules: [],
    });
    engine.setProfileDataFetcher(async () => ({
      tokenizerJSON: "{}",
      tokenizerConfigJSON: "{}",
    }));

    await engine.calculateTokens("first", "test-model");
    await engine.calculateTokens("second", "test-model");

    expect(fromPreTrainedMock).toHaveBeenCalledTimes(1);
    expect(engine.getCacheSize()).toBe(1);
  });

  it("并发冷加载共享实例，失败后可以重试", async () => {
    const engine = new TokenCalculatorEngine();
    engine.setRegistry({ profiles: [createProfile()], rules: [] });
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue({ tokenizerJSON: "{}" });
    engine.setProfileDataFetcher(fetcher);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await Promise.all(
          Array.from({ length: 8 }, () =>
            engine.getTokenizerByName("test-profile")
          )
        )
      ).toEqual(Array(8).fill(null));
      fromPreTrainedMock.mockImplementation(() => ({ encode: () => [1] }));
      const loaded = await Promise.all(
        Array.from({ length: 64 }, () =>
          engine.getTokenizerByName("test-profile")
        )
      );
      expect(loaded[0]).toBeTruthy();
      expect(new Set(loaded).size).toBe(1);
      expect(await engine.getTokenizerByName("test-profile")).toBe(loaded[0]);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fromPreTrainedMock).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  it.each(["registry", "cache", "fetcher"])(
    "%s 变化后在途加载不能回填旧实例",
    async (change) => {
      const engine = new TokenCalculatorEngine();
      const snapshot = { profiles: [createProfile()], rules: [] };
      engine.setRegistry(snapshot);
      let release!: (data: { tokenizerJSON: string }) => void;
      const oldData = new Promise<{ tokenizerJSON: string }>((r) => {
        release = r;
      });
      const fetcher = vi
        .fn()
        .mockReturnValueOnce(oldData)
        .mockResolvedValue({ tokenizerJSON: "{}" });
      engine.setProfileDataFetcher(fetcher);
      const old = engine.getTokenizerByName("test-profile");
      if (change === "registry") engine.setRegistry(snapshot);
      if (change === "cache") engine.clearCache();
      if (change === "fetcher") engine.setProfileDataFetcher(fetcher);
      fromPreTrainedMock.mockImplementation(() => ({ encode: () => [2] }));
      const current = await engine.getTokenizerByName("test-profile");
      release({ tokenizerJSON: "{}" });
      expect(await old).toBeNull();
      expect(await engine.getTokenizerByName("test-profile")).toBe(current);
      expect(current).toBeTruthy();
      expect(fromPreTrainedMock).toHaveBeenCalledTimes(1);
    }
  );

  it("应计算多模态 token 成本", () => {
    const engine = new TokenCalculatorEngine();

    expect(
      engine.calculateImageTokens(1024, 1024, {
        calculationMethod: "openai_tile",
        parameters: { baseCost: 85, tileCost: 170, tileSize: 512 },
      })
    ).toBe(765);
    expect(engine.calculateVideoTokens(1.2)).toBe(526);
    expect(engine.calculateAudioTokens(2.1)).toBe(96);
  });

  it("应按 DeepSeek 官方规则折算图片 token", () => {
    const engine = new TokenCalculatorEngine();
    const visionTokenCost = {
      calculationMethod: "deepseek_image_v41",
      parameters: {},
    } as const;
    const tokens = (width: number, height: number) =>
      engine.calculateImageTokens(width, height, visionTokenCost);

    expect(tokens(1280, 720)).toBe(578);
    expect(tokens(768, 768)).toBe(382);
    expect(tokens(1280, 1280)).toBe(994);
    expect(tokens(512, 512)).toBe(184);
    expect(tokens(256, 256)).toBe(184);
    expect(tokens(2000, 2000)).toBe(994);
    expect(tokens(5000, 5000)).toBe(994);
  });
});
