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
 * Token 计算核心引擎
 *
 * 纯逻辑实现，不依赖 Vue 响应式、Tauri API 或任何 UI 相关工具。
 * 可以在主线程和 Worker 线程中安全运行。
 *
 * v2 改造说明（详见 docs/Plan/分词器资产注册表方案.md）：
 * - 移除硬编码 tokenizer 包列表与正则映射
 * - 通过外部注入 profiles / rules 完成 modelId → tokenizer 的解析
 * - 计算结果新增 rawCount / tokenizerProfileId / tokenizerConfidence / appliedCalibration 字段
 */

import type { VisionTokenCost } from "../../types/llm-profiles";
import { createTextTokenScope } from "./token-calculation-scope";
import {
  DEFAULT_TOKENIZER_ID,
  LEGACY_TOKENIZER_ALIASES,
} from "./builtin-tokenizer-index";
import type {
  TokenizerProfile,
  TokenizerRule,
  TokenizerCalibration,
  TokenizerConfidence,
} from "./tokenizer-profile";

// 使用 any 类型暂时绕过类型导出问题
type PreTrainedTokenizer = any;

/**
 * 按需获取 profile 模型数据的回调（bundled / local / remote 共用）
 *
 * 主线程通过 needProfileData ↔ profileData 通道实现，Worker 在引擎内部
 * 把它包装成 Promise<string>。
 */
export type ProfileDataFetcher = (profileId: string) => Promise<{
  tokenizerJSON: string;
  tokenizerConfigJSON?: string;
}>;

/**
 * 已解析到的 profile（包含 calibration 等元数据）
 */
interface ResolvedProfile {
  profile: TokenizerProfile;
  matchSource: "rule" | "metadata" | "pattern" | "fallback";
  confidence: TokenizerConfidence;
}

/**
 * Token 计算结果
 *
 * v2 新增字段都是 additive optional，旧调用方零改动可继续工作。
 */
export interface TokenCalculationResult {
  /** Token 总数量（已应用 calibration） */
  count: number;
  /** 文本 Token 数量 */
  textTokenCount?: number;
  /** 媒体 Token 总数量 */
  mediaTokenCount?: number;
  /** 图片 Token 数量 */
  imageTokenCount?: number;
  /** 视频 Token 数量 */
  videoTokenCount?: number;
  /** 音频 Token 数量 */
  audioTokenCount?: number;
  /** 是否为估算值 */
  isEstimated: boolean;
  /** 使用的 tokenizer 名称（兼容旧字段，等价于 tokenizerProfileId） */
  tokenizerName: string;

  // ============ v2 新增 ============
  /** 未经 calibration 的原始 token 数（便于调试 / 展示） */
  rawCount?: number;
  /** 命中的 profile ID */
  tokenizerProfileId?: string;
  /** 置信度 */
  tokenizerConfidence?: TokenizerConfidence;
  /** 实际应用的 calibration（若 profile 配置了） */
  appliedCalibration?: TokenizerCalibration;
}

export class TokenCalculatorEngine {
  /** profileId → 已实例化的 tokenizer */
  private tokenizerCache = new Map<string, PreTrainedTokenizer>();

  private loadingTokenizers = new Map<
    string,
    Promise<PreTrainedTokenizer | null>
  >();
  private cacheGeneration = 0;

  /** Raw counts survive context builds; confidence and calibration are applied per caller. */
  private textTokenCache = this.createTextTokenCache();

  private createTextTokenCache() {
    return createTextTokenScope(
      async (text, profileId) => {
        // calculateProfileTokens loads the tokenizer before consulting this cache.
        const tokenizer = this.tokenizerCache.get(profileId);
        return {
          count: tokenizer.encode(text, undefined, {
            add_special_tokens: true,
          }).length,
          isEstimated: false,
          tokenizerName: profileId,
        };
      },
      () => ({ revision: this.cacheGeneration })
    );
  }

  /** profileId → profile */
  private profiles = new Map<string, TokenizerProfile>();

  /** 用户匹配规则 */
  private rules: TokenizerRule[] = [];

  /** 所有 profile 来源共用的按需数据获取回调（一般由 Worker 注入） */
  private profileDataFetcher: ProfileDataFetcher | null = null;

  // =================================================================
  // 注册表接入
  // =================================================================

  /**
   * 推送注册表快照（来自主线程 store）
   *
   * 调用此方法会重置 tokenizerCache（profile 可能发生变化）
   */
  setRegistry(snapshot: {
    profiles: TokenizerProfile[];
    rules: TokenizerRule[];
  }): void {
    this.profiles = new Map(snapshot.profiles.map((p) => [p.id, p]));
    this.rules = snapshot.rules.slice();
    this.clearCache();
  }

  /**
   * 注入 profile 模型数据的按需获取回调
   */
  setProfileDataFetcher(fetcher: ProfileDataFetcher | null): void {
    this.profileDataFetcher = fetcher;
    this.clearCache();
  }

  /**
   * 获取当前注册的所有 profile（用于调试 / UI 展示）
   */
  listProfiles(): TokenizerProfile[] {
    return Array.from(this.profiles.values());
  }

  /**
   * 通过 ID 拿到 profile（缺失返回 undefined）
   */
  getProfile(profileId: string): TokenizerProfile | undefined {
    return (
      this.profiles.get(profileId) ??
      this.profiles.get(LEGACY_TOKENIZER_ALIASES[profileId])
    );
  }

  private defaultProfile(): TokenizerProfile | undefined {
    const profile = this.profiles.get(DEFAULT_TOKENIZER_ID);
    return profile?.enabled !== false ? profile : undefined;
  }

  private resolvedProfile(
    profile: TokenizerProfile,
    matchSource: ResolvedProfile["matchSource"],
    modelId: string
  ): ResolvedProfile {
    const usesGenericEstimate =
      matchSource === "fallback" ||
      (profile.id === DEFAULT_TOKENIZER_ID &&
        profile.source.type === "bundled" &&
        !profile.modelPatterns.some((pattern) => {
          try {
            return new RegExp(pattern, "i").test(modelId);
          } catch {
            return false;
          }
        }));
    return {
      profile,
      matchSource,
      confidence: usesGenericEstimate ? "estimated" : profile.confidence,
    };
  }

  // =================================================================
  // Profile 解析
  // =================================================================

  /**
   * 按优先级解析 modelId 应使用的 profile：
   * 1. 用户在 rules 中配置的显式 override
   * 2. 已物化模型的 tokenizerProfileId 指向的 profile
   * 3. profile.modelPatterns 匹配
   * 4. OpenAI 通用估算；不可用时调用方退到字符级估算
   */
  resolveProfile(
    modelId: string,
    _provider?: string,
    tokenizerProfileId?: string
  ): ResolvedProfile | null {
    // 1. 用户规则
    const sortedRules = this.rules
      .filter((r) => r.enabled !== false)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0));

    for (const rule of sortedRules) {
      try {
        if (new RegExp(rule.pattern, "i").test(modelId)) {
          const profile = this.getProfile(rule.profileId);
          if (profile && profile.enabled !== false) {
            return this.resolvedProfile(profile, "rule", modelId);
          }
        }
      } catch {
        // 忽略坏正则
      }
    }

    // 2. Persisted model snapshot. Do not consult mutable metadata rules here.
    if (tokenizerProfileId) {
      const profile = this.getProfile(tokenizerProfileId);
      if (profile && profile.enabled !== false) {
        return this.resolvedProfile(profile, "metadata", modelId);
      }
    }

    // 3. profile.modelPatterns
    for (const profile of this.profiles.values()) {
      if (profile.enabled === false) continue;
      for (const pattern of profile.modelPatterns) {
        try {
          if (new RegExp(pattern, "i").test(modelId)) {
            return this.resolvedProfile(profile, "pattern", modelId);
          }
        } catch {
          // 忽略坏正则
        }
      }
    }

    const fallback = this.defaultProfile();
    return fallback
      ? this.resolvedProfile(fallback, "fallback", modelId)
      : null;
  }

  // =================================================================
  // Tokenizer 实例化（懒加载 + 缓存）
  // =================================================================

  private async loadTokenizerForProfile(
    profile: TokenizerProfile
  ): Promise<PreTrainedTokenizer | null> {
    const cached = this.tokenizerCache.get(profile.id);
    if (cached) return cached;

    const loading = this.loadingTokenizers.get(profile.id);
    if (loading) return loading;
    const generation = this.cacheGeneration;
    const fetcher = this.profileDataFetcher;
    const pending = (async () => {
      try {
        if (!fetcher) {
          console.warn(
            `[TokenCalculator] profile "${profile.id}" 来源为 ${profile.source.type}，但未注入 profileDataFetcher`
          );
          return null;
        }
        const { tokenizerJSON, tokenizerConfigJSON } = await fetcher(
          profile.id
        );
        if (generation !== this.cacheGeneration) return null;
        const { TokenizerLoader } = await import("@lenml/tokenizers");
        if (generation !== this.cacheGeneration) return null;
        const tokenizer = TokenizerLoader.fromPreTrained({
          tokenizerJSON: JSON.parse(tokenizerJSON),
          tokenizerConfig: tokenizerConfigJSON
            ? JSON.parse(tokenizerConfigJSON)
            : undefined,
        });
        if (tokenizer) this.tokenizerCache.set(profile.id, tokenizer);
        return tokenizer;
      } catch (error) {
        console.error(
          `[TokenCalculator] Failed to load tokenizer for profile "${profile.id}":`,
          error
        );
        return null;
      }
    })();
    this.loadingTokenizers.set(profile.id, pending);
    try {
      return await pending;
    } finally {
      if (this.loadingTokenizers.get(profile.id) === pending) {
        this.loadingTokenizers.delete(profile.id);
      }
    }
  }

  async getTokenizerByName(
    profileId: string
  ): Promise<PreTrainedTokenizer | null> {
    const profile = this.getProfile(profileId);
    if (!profile) return null;
    return this.loadTokenizerForProfile(profile);
  }

  async getTokenizer(
    modelId: string,
    provider?: string,
    tokenizerProfileId?: string
  ): Promise<PreTrainedTokenizer | null> {
    const resolved = this.resolveProfile(modelId, provider, tokenizerProfileId);
    if (!resolved) return null;
    const tokenizer = await this.loadTokenizerForProfile(resolved.profile);
    const fallback = this.defaultProfile();
    return (
      tokenizer ??
      (fallback && fallback.id !== resolved.profile.id
        ? this.loadTokenizerForProfile(fallback)
        : null)
    );
  }

  // =================================================================
  // 计算入口
  // =================================================================

  /**
   * 应用 calibration 后返回最终 count
   */
  private applyCalibration(
    rawCount: number,
    calibration?: TokenizerCalibration
  ): number {
    if (!calibration) return rawCount;
    const multiplier = calibration.multiplier ?? 1;
    const overhead = calibration.fixedOverhead ?? 0;
    return Math.max(0, Math.round(rawCount * multiplier + overhead));
  }

  private async calculateProfileTokens(
    text: string,
    profile: TokenizerProfile,
    confidence: TokenizerConfidence
  ): Promise<TokenCalculationResult | null> {
    const tokenizer = await this.loadTokenizerForProfile(profile);
    if (!tokenizer) return null;
    try {
      const { count: rawCount } = await this.textTokenCache(text, profile.id);
      return {
        count: this.applyCalibration(rawCount, profile.calibration),
        rawCount,
        isEstimated: confidence !== "exact",
        tokenizerName: profile.id,
        tokenizerProfileId: profile.id,
        tokenizerConfidence: confidence,
        appliedCalibration: profile.calibration,
      };
    } catch (error) {
      console.error(
        `[TokenCalculator] Error encoding text with profile "${profile.id}":`,
        error
      );
      return null;
    }
  }

  private async calculateFallbackTokens(
    text: string,
    failedProfileId?: string
  ): Promise<TokenCalculationResult> {
    const fallback = this.defaultProfile();
    if (fallback && fallback.id !== failedProfileId) {
      const result = await this.calculateProfileTokens(
        text,
        fallback,
        "estimated"
      );
      if (result) return result;
    }
    return this.estimateTokens(text);
  }

  async calculateTokens(
    text: string,
    modelId: string,
    tokenizerProfileId?: string
  ): Promise<TokenCalculationResult> {
    if (!text) {
      return {
        count: 0,
        rawCount: 0,
        isEstimated: false,
        tokenizerName: "none",
      };
    }

    const sanitizedText = this._sanitizeText(text);
    const resolved = this.resolveProfile(
      modelId,
      undefined,
      tokenizerProfileId
    );

    if (resolved) {
      const result = await this.calculateProfileTokens(
        sanitizedText,
        resolved.profile,
        resolved.confidence
      );
      if (result) return result;
    }

    return this.calculateFallbackTokens(sanitizedText, resolved?.profile.id);
  }

  estimateTokens(text: string): TokenCalculationResult {
    const sanitizedText = this._sanitizeText(text);
    const chineseChars = (sanitizedText.match(/[\u4e00-\u9fa5]/g) || []).length;
    const specialChars = (sanitizedText.match(/[^\w\s\u4e00-\u9fa5]/g) || [])
      .length;
    const otherChars = sanitizedText.length - chineseChars - specialChars;

    const estimatedCount = Math.ceil(
      chineseChars / 1.5 + otherChars / 4 + specialChars
    );

    return {
      count: estimatedCount,
      rawCount: estimatedCount,
      isEstimated: true,
      tokenizerName: "estimator",
      tokenizerProfileId: undefined,
      tokenizerConfidence: "estimated",
    };
  }

  async calculateTokensByTokenizer(
    text: string,
    profileId: string
  ): Promise<TokenCalculationResult> {
    if (!text) {
      return {
        count: 0,
        rawCount: 0,
        isEstimated: false,
        tokenizerName: "none",
      };
    }

    const sanitizedText = this._sanitizeText(text);
    const profile = this.getProfile(profileId);

    if (profile && profile.enabled !== false) {
      const confidence =
        profile.id === DEFAULT_TOKENIZER_ID && profileId !== profile.id
          ? "estimated"
          : profile.confidence;
      const result = await this.calculateProfileTokens(
        sanitizedText,
        profile,
        confidence
      );
      if (result) return result;
    }

    return this.calculateFallbackTokens(sanitizedText, profile?.id);
  }

  async getTokenizedText(
    text: string,
    identifier: string,
    useTokenizerName: boolean = false
  ): Promise<{ tokens: Array<{ text: string; id: number }> } | null> {
    if (!text) return { tokens: [] };

    const sanitizedText = this._sanitizeText(text);
    const tokenizer = useTokenizerName
      ? await this.getTokenizerByName(identifier)
      : await this.getTokenizer(identifier);

    if (!tokenizer) return null;

    try {
      const encoded = tokenizer.encode(sanitizedText, undefined, {
        add_special_tokens: true,
      });
      const tokens: Array<{ text: string; id: number }> = [];
      for (const tokenId of encoded) {
        try {
          const tokenText = tokenizer.decode([tokenId], {
            skip_special_tokens: false,
          });
          tokens.push({ text: tokenText, id: tokenId });
        } catch {
          tokens.push({ text: `[Token ${tokenId}]`, id: tokenId });
        }
      }
      return { tokens };
    } catch (error) {
      console.error("[TokenCalculator] Failed to tokenize text:", error);
      return null;
    }
  }

  clearCache(): void {
    this.cacheGeneration++;
    this.textTokenCache = this.createTextTokenCache();
    this.loadingTokenizers.clear();
    this.tokenizerCache.clear();
  }

  /**
   * 获取所有可用的分词器列表（基于当前注册的 profile）
   */
  getAvailableTokenizers(): Array<{ name: string; description: string }> {
    return Array.from(this.profiles.values())
      .filter((p) => p.enabled !== false)
      .map((p) => ({
        name: p.id,
        description: p.description || p.name,
      }));
  }

  /**
   * 获取缓存的 tokenizer 数量
   */
  getCacheSize(): number {
    return this.tokenizerCache.size;
  }

  // =================================================================
  // 多模态 Token 估算（与 v1 完全一致）
  // =================================================================

  calculateImageTokens(
    width: number,
    height: number,
    visionTokenCost: VisionTokenCost
  ): number {
    const { calculationMethod, parameters } = visionTokenCost;
    switch (calculationMethod) {
      case "fixed":
        return parameters.costPerImage || 0;
      case "openai_tile":
        return this.calculateOpenAITileTokens(width, height, parameters);
      case "claude_3":
        return parameters.costPerImage || 0;
      case "gemini_2_0":
        return this.calculateGemini2ImageTokens(width, height);
      case "deepseek_image_v41":
        return this.calculateDeepSeekV41ImageTokens(width, height);
      default:
        return 0;
    }
  }

  private calculateGemini2ImageTokens(width: number, height: number): number {
    if (width <= 384 && height <= 384) return 258;
    return Math.ceil(width / 768) * Math.ceil(height / 768) * 258;
  }

  /**
   * DeepSeek V4.1 视觉输入计算。
   *
   * 语义来自官方文档计算器实现：14px patch、3 倍降采样、1024 token 上限，
   * 且小于最小像素面积时按比例放大。
   */
  private calculateDeepSeekV41ImageTokens(
    width: number,
    height: number
  ): number {
    const patchSize = 14;
    const downsampleRatio = 3;
    const maxNToken = 1024;
    const minPixels = 295936;

    const floorDiv = (value: number, divisor: number) =>
      Math.floor(value / divisor);
    const ceilDiv = (value: number, divisor: number) =>
      Math.floor((value + divisor - 1) / divisor);
    const truncate = Math.trunc;

    const calcNumTokens = (nLlmH: number, nLlmW: number) =>
      nLlmH * (nLlmW + 1) + 2;

    // DeepSeek 官方实现会在 resize 内部交换宽高；这里保留该语义，
    // 使迭代收敛结果与文档计算器一致。
    const solveResizeRatio = (
      safeWidth: number,
      safeHeight: number,
      target: number
    ) => {
      const ratio = safeWidth / safeHeight;
      const exactH = Math.sqrt((target - 2) / ratio + 0.25) - 0.5;
      const exactW = exactH * ratio;
      let bestHeight: number;
      let bestWidth: number;

      if (exactH < 1) {
        const nH = 1;
        const nW = floorDiv(target - 2, nH + 1);
        bestHeight = nH * patchSize * downsampleRatio;
        bestWidth = nW * patchSize * downsampleRatio;
      } else if (exactW < 1) {
        const nH = 1;
        const nW = floorDiv(target - 2, nH) - 1;
        if (!(nW > 1)) throw new Error("DeepSeek image size is too small");
        bestWidth = nW * patchSize * downsampleRatio;
        bestHeight = nH * patchSize * downsampleRatio;
      } else {
        const nH = truncate(exactH);
        const nW = truncate(exactW);
        const heightRatio = (nH * patchSize * downsampleRatio) / safeHeight;
        const widthRatio = (nW * patchSize * downsampleRatio) / safeWidth;
        const scale = Math.min(heightRatio, widthRatio);
        bestWidth = truncate((safeWidth * scale) / patchSize) * patchSize;
        bestHeight = truncate((safeHeight * scale) / patchSize) * patchSize;
      }

      const nLlmH = ceilDiv(floorDiv(bestHeight, patchSize), downsampleRatio);
      const nLlmW = ceilDiv(floorDiv(bestWidth, patchSize), downsampleRatio);
      return {
        nLlmH,
        nLlmW,
        bestHeight,
        bestWidth,
        numTokens: calcNumTokens(nLlmH, nLlmW),
      };
    };

    const safeResize = (
      safeWidth: number,
      safeHeight: number,
      safeResizedHeight: number,
      safeResizedWidth: number
    ) => {
      const nLlmH = ceilDiv(
        floorDiv(safeResizedHeight, patchSize),
        downsampleRatio
      );
      const nLlmW = ceilDiv(
        floorDiv(safeResizedWidth, patchSize),
        downsampleRatio
      );
      let result = {
        nLlmH,
        nLlmW,
        bestHeight: safeResizedHeight,
        bestWidth: safeResizedWidth,
        numTokens: calcNumTokens(nLlmH, nLlmW),
      };

      if (result.numTokens > maxNToken) {
        result = solveResizeRatio(safeWidth, safeHeight, maxNToken);
        if (!(result.numTokens <= maxNToken)) {
          let target = maxNToken;
          while (result.numTokens > maxNToken) {
            target -= 1;
            result = solveResizeRatio(safeWidth, safeHeight, target);
          }
        }
      }

      return result;
    };

    const calcResizeInner = (sourceWidth: number, sourceHeight: number) => {
      let currentWidth = sourceWidth;
      let currentHeight = sourceHeight;
      const area = currentWidth * currentHeight;
      if (area < minPixels && area > 0) {
        const scale = Math.sqrt(minPixels / area);
        currentWidth = truncate(currentWidth * scale);
        currentHeight = truncate(currentHeight * scale);
      }

      const resizedWidth = ceilDiv(currentWidth, patchSize) * patchSize;
      const resizedHeight = ceilDiv(currentHeight, patchSize) * patchSize;
      return safeResize(sourceHeight, sourceWidth, resizedHeight, resizedWidth);
    };

    let result = calcResizeInner(width, height);
    for (let iteration = 1; iteration < 10; iteration += 1) {
      const next = calcResizeInner(result.bestWidth, result.bestHeight);
      if (
        next.nLlmH === result.nLlmH &&
        next.nLlmW === result.nLlmW &&
        next.bestHeight === result.bestHeight &&
        next.bestWidth === result.bestWidth &&
        next.numTokens === result.numTokens
      ) {
        return result.numTokens;
      }
      result = next;
    }

    throw new Error("DeepSeek image token calculation did not converge");
  }

  calculateVideoTokens(durationSeconds: number): number {
    return Math.ceil(durationSeconds) * 263;
  }

  calculateAudioTokens(durationSeconds: number): number {
    return Math.ceil(durationSeconds) * 32;
  }

  private calculateOpenAITileTokens(
    width: number,
    height: number,
    parameters: any
  ): number {
    const baseCost = parameters.baseCost || 85;
    const tileCost = parameters.tileCost || 170;
    const tileSize = parameters.tileSize || 512;

    let sw = width,
      sh = height;
    if (width > 2048 || height > 2048) {
      const scale = Math.min(2048 / width, 2048 / height);
      sw = Math.floor(width * scale);
      sh = Math.floor(height * scale);
    }

    const ss = Math.min(sw, sh);
    if (ss > 768) {
      const scale = 768 / ss;
      sw = Math.floor(sw * scale);
      sh = Math.floor(sh * scale);
    }

    return (
      baseCost + Math.ceil(sw / tileSize) * Math.ceil(sh / tileSize) * tileCost
    );
  }

  private _sanitizeText(text: string): string {
    return text.replace(
      /!\[.*?\]\(data:image\/[a-zA-Z0-9-+.]+;base64,.*?\)/g,
      "[IMAGE]"
    );
  }
}

export const tokenCalculatorEngine = new TokenCalculatorEngine();
