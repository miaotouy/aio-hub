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

import { imageBackgroundRule } from "@/shared/image-transparency";
import { computed, watch } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { customMessage } from "@/utils/customMessage";
import { createDefaultMediaTypeConfig } from "../utils/mediaParameterDefaults";
import { isOpenRouterProfile } from "@aiohub/llm-core";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useMediaGenParamRules } from "./useMediaGenParamRules";
import { parseModelCombo } from "@/utils/modelIdUtils";
import { getMediaContextToggleUi } from "../utils/contextToggleUi";
import type { MediaTaskType } from "../types";

const logger = createModuleLogger("media-generator/parameters");

export function useMediaGenParameterState() {
  const store = useMediaGenStore();
  const { getProfileById, patchProfileModel } = useLlmProfiles();
  const { getModelParamRules, usesAspectRatioMode, sanitizeParams } =
    useMediaGenParamRules();

  const currentTypeConfig = computed(
    () => store.currentConfig.types[store.currentConfig.activeType]
  );

  const selectedModelCombo = computed({
    get: () => currentTypeConfig.value.modelCombo,
    set: (val) => {
      if (currentTypeConfig.value.modelCombo === val) return;
      currentTypeConfig.value.modelCombo = val;
      applyActiveModelDefaults();
    },
  });

  const selectedModelInfo = computed(() => {
    if (!selectedModelCombo.value) return null;
    const [profileId, modelId] = parseModelCombo(selectedModelCombo.value);
    const profile = getProfileById(profileId);
    if (!profile) return null;
    const model = profile.models.find((m) => m.id === modelId);
    return {
      profile,
      model,
      provider: profile.type,
      modelId: model?.id || modelId,
    };
  });

  const mediaType = computed({
    get: () => store.currentConfig.activeType,
    set: (val: MediaTaskType) => {
      if (store.currentConfig.activeType === val) return;

      currentTypeConfig.value.includeContext =
        store.currentConfig.includeContext;
      store.currentConfig.activeType = val;
      store.currentConfig.includeContext =
        store.currentConfig.types[val]?.includeContext ?? false;
    },
  });

  const params = computed(() => currentTypeConfig.value.params);

  const sizeWidth = computed({
    get: () => {
      const [w] = (params.value.size || "1024x1024").split("x");
      return parseInt(w) || 1024;
    },
    set: (val) => {
      const [, h] = (params.value.size || "1024x1024").split("x");
      params.value.size = val + "x" + (h || 1024);
    },
  });

  const sizeHeight = computed({
    get: () => {
      const [, h] = (params.value.size || "1024x1024").split("x");
      return parseInt(h) || 1024;
    },
    set: (val) => {
      const [w] = (params.value.size || "1024x1024").split("x");
      params.value.size = (w || 1024) + "x" + val;
    },
  });

  const swapSize = () => {
    const [w, h] = (params.value.size || "1024x1024").split("x");
    params.value.size = (h || 1024) + "x" + (w || 1024);
  };

  const supportsConversationalContext = computed(() => {
    const info = selectedModelInfo.value;
    return (
      info?.profile.type === "openai-responses" ||
      info?.model?.capabilities?.preferChat === true
    );
  });

  const isContextToggleAvailable = () =>
    getMediaContextToggleUi(
      mediaType.value,
      supportsConversationalContext.value
    ).visible;

  const getIncludeContextDefault = () => {
    if (!isContextToggleAvailable()) return false;

    const iterativeRefinement =
      selectedModelInfo.value?.model?.capabilities?.iterativeRefinement;
    return iterativeRefinement !== undefined
      ? iterativeRefinement
      : supportsConversationalContext.value;
  };

  const syncActiveTypeIncludeContext = (forceDefault = false) => {
    if (!isContextToggleAvailable()) {
      currentTypeConfig.value.includeContext = false;
      store.currentConfig.includeContext = false;
      return;
    }

    if (forceDefault || currentTypeConfig.value.includeContext === undefined) {
      currentTypeConfig.value.includeContext = getIncludeContextDefault();
    }
    store.currentConfig.includeContext =
      currentTypeConfig.value.includeContext ?? false;
  };

  const includeContext = computed({
    get: () =>
      currentTypeConfig.value.includeContext ??
      store.currentConfig.includeContext,
    set: async (val) => {
      currentTypeConfig.value.includeContext = val;
      store.currentConfig.includeContext = val;

      if (selectedModelInfo.value) {
        const { profile, model } = selectedModelInfo.value;
        if (profile && model) {
          try {
            await patchProfileModel(profile.id, model.id, {
              capabilities: { iterativeRefinement: val },
            });
          } catch (error) {
            logger.error("保存上下文开关到模型配置失败", error);
            customMessage.error("保存上下文开关失败");
          }
        }
      }
    },
  });

  const contextToggleUi = computed(() =>
    getMediaContextToggleUi(
      mediaType.value,
      supportsConversationalContext.value
    )
  );

  const showContextToggle = computed(() => contextToggleUi.value.visible);
  const contextToggleTitle = computed(() => contextToggleUi.value.title);
  const contextToggleTooltip = computed(() => contextToggleUi.value.tooltip);

  const paramRules = computed(() => {
    if (!selectedModelInfo.value) return undefined;
    return getModelParamRules(selectedModelInfo.value.model);
  });

  const sizeMode = computed(() => {
    const rules = paramRules.value;
    if (!rules) return "preset";
    if (usesAspectRatioMode(rules)) return "aspectRatio";
    return rules.size?.mode || "preset";
  });

  const sizeOptions = computed(() => {
    return (
      paramRules.value?.size?.presets ||
      (mediaType.value === "video"
        ? [
            { label: "720p (1280x720)", value: "1280x720" },
            { label: "1080p (1920x1080)", value: "1920x1080" },
          ]
        : [
            { label: "1:1 (1024x1024)", value: "1024x1024" },
            { label: "16:9 (1792x1024)", value: "1792x1024" },
            { label: "9:16 (1024x1792)", value: "1024x1792" },
          ])
    );
  });

  const aspectRatioOptions = computed(
    () => paramRules.value?.aspectRatioMode?.ratios || []
  );
  const resolutionOptions = computed(
    () => paramRules.value?.aspectRatioMode?.resolutions || []
  );
  const freeConstraints = computed(() => paramRules.value?.size?.constraints);

  const sizeValidationError = computed(() => {
    if (sizeMode.value !== "free" || !freeConstraints.value) return null;
    const c = freeConstraints.value;
    const [w, h] = (params.value.size || "").split("x").map(Number);
    if (!w || !h) return null;

    if (c.maxWidth && w > c.maxWidth)
      return "宽度不能超过 " + c.maxWidth + "px";
    if (c.maxHeight && h > c.maxHeight)
      return "高度不能超过 " + c.maxHeight + "px";
    if (c.stepSize && (w % c.stepSize !== 0 || h % c.stepSize !== 0))
      return "宽高必须是 " + c.stepSize + "px 的整数倍";
    if (c.maxAspectRatio) {
      const ratio = Math.max(w, h) / Math.min(w, h);
      if (ratio > c.maxAspectRatio)
        return "长边:短边 不能超过 " + c.maxAspectRatio + ":1";
    }
    if (c.minPixels && w * h < c.minPixels)
      return "总像素数不能小于 " + c.minPixels.toLocaleString();
    if (c.maxPixels && w * h > c.maxPixels)
      return "总像素数不能超过 " + c.maxPixels.toLocaleString();
    return null;
  });

  const supportsQuality = computed(
    () =>
      paramRules.value?.quality !== undefined &&
      (paramRules.value.quality as any).supported !== false
  );
  const qualityOptions = computed(
    () => (paramRules.value?.quality as any)?.options || []
  );

  const supportsStyle = computed(
    () =>
      paramRules.value?.style !== undefined &&
      (paramRules.value.style as any).supported !== false
  );
  const styleOptions = computed(
    () => (paramRules.value?.style as any)?.options || []
  );

  const supportsNegativePrompt = computed(
    () => paramRules.value?.negativePrompt?.supported !== false
  );
  const supportsSeed = computed(
    () =>
      !["speech", "music"].includes(mediaType.value) &&
      paramRules.value?.seed?.supported !== false
  );

  const backgroundOptions = computed(
    () => imageBackgroundRule(paramRules.value)?.options ?? []
  );
  const supportsTransparency = computed(
    () => backgroundOptions.value.length > 0
  );

  const supportsInputFidelity = computed(
    () => paramRules.value?.inputFidelity?.supported === true
  );

  const supportsPartialImages = computed(
    () => paramRules.value?.partialImages?.supported === true
  );
  const maxPartialImages = computed(
    () => paramRules.value?.partialImages?.max ?? 3
  );

  const supportsSteps = computed(
    () => paramRules.value?.steps?.supported === true
  );
  const supportsCfg = computed(
    () => paramRules.value?.guidanceScale?.supported === true
  );

  const supportsModeration = computed(
    () => paramRules.value?.moderation?.supported === true
  );
  const moderationOptions = computed(
    () => paramRules.value?.moderation?.options || []
  );

  const supportsOutputFormat = computed(
    () => paramRules.value?.outputFormat?.supported !== false
  );
  const outputFormatOptions = computed(
    () => paramRules.value?.outputFormat?.options || []
  );

  const supportsOutputCompression = computed(
    () => paramRules.value?.outputCompression?.supported === true
  );

  const supportsBatch = computed(
    () => paramRules.value?.batchSize?.supported !== false
  );
  const maxBatchSize = computed(() => paramRules.value?.batchSize?.max || 4);

  const durationSeconds = computed({
    get: () => params.value.durationSeconds ?? params.value.duration ?? 5,
    set: (val) => {
      params.value.durationSeconds = val;
      params.value.duration = val;
    },
  });

  const supportsDuration = computed(
    () => paramRules.value?.duration?.supported !== false
  );
  const durationOptions = computed(
    () => paramRules.value?.duration?.options || []
  );
  const durationMin = computed(() => paramRules.value?.duration?.min ?? 1);
  const durationMax = computed(() => paramRules.value?.duration?.max ?? 15);
  const durationStep = computed(() => paramRules.value?.duration?.step ?? 1);

  const supportsPromptEnhancement = computed(
    () => paramRules.value?.promptEnhancement?.supported === true
  );
  const supportsGenerateAudio = computed(
    () => paramRules.value?.generateAudio?.supported === true
  );
  const supportsWatermark = computed(
    () => paramRules.value?.watermark?.supported === true
  );
  const supportsCameraFixed = computed(
    () => paramRules.value?.cameraFixed?.supported === true
  );
  const supportsMovementAmplitude = computed(
    () => paramRules.value?.movementAmplitude?.supported === true
  );
  const movementAmplitudeOptions = computed(
    () => (paramRules.value?.movementAmplitude as any)?.options || []
  );

  const isSuno = computed(() => {
    return selectedModelInfo.value?.provider === "suno-newapi";
  });

  const isMiniMaxMusic = computed(() => {
    return selectedModelInfo.value?.provider === "minimax-music";
  });

  const isMiniMaxCoverModel = computed(() => {
    return (
      isMiniMaxMusic.value &&
      selectedModelInfo.value?.modelId.startsWith("music-cover") === true
    );
  });

  const isMiniMaxTextMusicModel = computed(() => {
    return (
      isMiniMaxMusic.value &&
      selectedModelInfo.value?.modelId.startsWith("music-cover") !== true
    );
  });

  const ensureMiniMaxAudioSetting = () => {
    params.value.audio_setting ||= {
      sample_rate: 44100,
      bitrate: 256000,
      format: "mp3",
    };
    return params.value.audio_setting;
  };

  const minimaxSampleRate = computed({
    get: () => ensureMiniMaxAudioSetting().sample_rate || 44100,
    set: (val) => {
      ensureMiniMaxAudioSetting().sample_rate = val;
    },
  });

  const minimaxBitrate = computed({
    get: () => ensureMiniMaxAudioSetting().bitrate || 256000,
    set: (val) => {
      ensureMiniMaxAudioSetting().bitrate = val;
    },
  });

  const minimaxAudioFormat = computed({
    get: () => ensureMiniMaxAudioSetting().format || "mp3",
    set: (val) => {
      ensureMiniMaxAudioSetting().format = val;
    },
  });

  const isOpenRouterChannel = computed(() => {
    const profile = selectedModelInfo.value?.profile;
    return profile ? isOpenRouterProfile(profile) : false;
  });
  const speechVoiceOptions = computed(() =>
    isOpenRouterChannel.value
      ? []
      : [
          "alloy",
          "ash",
          "ballad",
          "coral",
          "echo",
          "fable",
          "nova",
          "onyx",
          "sage",
          "shimmer",
        ]
  );
  const speechFormatOptions = computed(() =>
    isOpenRouterChannel.value ? ["mp3", "pcm"] : ["mp3", "wav", "opus", "aac"]
  );

  // audio.cpp 渠道的音色由服务端预设/voice_dir 决定，且只输出 WAV，
  // OpenAI 默认的 alloy/mp3 不适用，默认不指定 voice 并以 wav 为默认格式。
  const isAudioCppChannel = computed(
    () => selectedModelInfo.value?.provider === "audiocpp"
  );

  const ensureAudioConfig = () => {
    params.value.audioConfig ||= {
      voice:
        isAudioCppChannel.value || isOpenRouterChannel.value
          ? undefined
          : "alloy",
      responseFormat: "mp3",
      speed: 1,
    };
    if (isAudioCppChannel.value) {
      if (params.value.audioConfig.voice === "alloy") {
        params.value.audioConfig.voice = undefined;
      }
      if (params.value.audioConfig.responseFormat === "mp3") {
        params.value.audioConfig.responseFormat = undefined;
      }
    }
    return params.value.audioConfig;
  };

  const speechVoice = computed({
    get: () =>
      ensureAudioConfig().voice ||
      (isAudioCppChannel.value || isOpenRouterChannel.value ? "" : "alloy"),
    set: (val) => {
      ensureAudioConfig().voice = val || undefined;
    },
  });

  const speechFormat = computed({
    get: () =>
      ensureAudioConfig().responseFormat ||
      (isAudioCppChannel.value ? "wav" : "mp3"),
    set: (val) => {
      ensureAudioConfig().responseFormat = val || undefined;
    },
  });

  const speechSpeed = computed({
    get: () => ensureAudioConfig().speed ?? 1,
    set: (val) => {
      ensureAudioConfig().speed = val;
    },
  });

  const speechInstructions = computed({
    get: () => params.value.instructions || "",
    set: (val) => {
      params.value.instructions = val;
    },
  });

  const modelCapabilities = computed(() => {
    const baseCaps = { embedding: false, rerank: false };
    if (mediaType.value === "image")
      return { ...baseCaps, imageGeneration: true };
    if (mediaType.value === "video")
      return { ...baseCaps, videoGeneration: true };
    if (mediaType.value === "speech")
      return { ...baseCaps, audioGeneration: true };
    if (mediaType.value === "music")
      return { ...baseCaps, musicGeneration: true };
    return baseCaps;
  });

  function syncMiniMaxMusicMode() {
    if (selectedModelInfo.value?.provider !== "minimax-music") return;

    const nextMode = selectedModelInfo.value.modelId.startsWith("music-cover")
      ? "cover"
      : currentTypeConfig.value.params.minimax_music_mode === "instrumental"
        ? "instrumental"
        : "song";
    currentTypeConfig.value.params.minimax_music_mode = nextMode;

    if (
      nextMode === "cover" &&
      !["optimizer", "manual", "generate"].includes(
        currentTypeConfig.value.params.lyrics_source
      )
    ) {
      currentTypeConfig.value.params.lyrics_source = "optimizer";
    }
  }

  function applyActiveModelDefaults() {
    if (!selectedModelCombo.value) {
      currentTypeConfig.value.includeContext = false;
      store.currentConfig.includeContext = false;
      return;
    }

    syncActiveTypeIncludeContext(true);

    const rules = paramRules.value;
    if (rules) {
      const next = sanitizeParams(
        {
          ...createDefaultMediaTypeConfig(mediaType.value).params,
          ...params.value,
        },
        rules,
        { fillDefaults: true }
      );
      if (rules.size?.default) next.size = rules.size.default;
      replaceActiveParams(next);
    }
    syncMiniMaxMusicMode();
  }

  const defaultParams = computed(() => {
    const defaults = createDefaultMediaTypeConfig(mediaType.value).params;
    if (paramRules.value?.size?.default) {
      defaults.size = paramRules.value.size.default;
    }
    return paramRules.value
      ? sanitizeParams(defaults, paramRules.value, { fillDefaults: true })
      : defaults;
  });

  function resetActiveModelParams() {
    replaceActiveParams(structuredClone(defaultParams.value));
    syncMiniMaxMusicMode();
  }

  function replaceActiveParams(next: Record<string, any>) {
    const target = currentTypeConfig.value.params;
    for (const key of Object.keys(target)) {
      if (!(key in next)) delete target[key];
    }
    Object.assign(target, next);
  }

  return {
    currentTypeConfig,
    defaultParams,
    resetActiveModelParams,
    selectedModelCombo,
    selectedModelInfo,
    mediaType,
    params,
    sizeWidth,
    sizeHeight,
    swapSize,
    supportsConversationalContext,
    syncActiveTypeIncludeContext,
    includeContext,
    contextToggleUi,
    showContextToggle,
    contextToggleTitle,
    contextToggleTooltip,
    paramRules,
    sizeMode,
    sizeOptions,
    aspectRatioOptions,
    resolutionOptions,
    sizeValidationError,
    supportsQuality,
    qualityOptions,
    supportsStyle,
    styleOptions,
    supportsNegativePrompt,
    supportsSeed,
    supportsTransparency,
    backgroundOptions,
    supportsInputFidelity,
    supportsPartialImages,
    maxPartialImages,
    supportsSteps,
    supportsCfg,
    supportsModeration,
    moderationOptions,
    supportsOutputFormat,
    outputFormatOptions,
    supportsOutputCompression,
    supportsBatch,
    maxBatchSize,
    durationSeconds,
    supportsDuration,
    durationOptions,
    durationMin,
    durationMax,
    durationStep,
    supportsPromptEnhancement,
    supportsGenerateAudio,
    supportsWatermark,
    supportsCameraFixed,
    supportsMovementAmplitude,
    movementAmplitudeOptions,
    isSuno,
    isMiniMaxMusic,
    isMiniMaxCoverModel,
    isMiniMaxTextMusicModel,
    minimaxSampleRate,
    minimaxBitrate,
    minimaxAudioFormat,
    speechVoiceOptions,
    speechFormatOptions,
    speechVoice,
    speechFormat,
    speechSpeed,
    speechInstructions,
    modelCapabilities,
    syncMiniMaxMusicMode,
  };
}

/** Mounted once by the workbench, independent of sidebar visibility. */
export function useMediaGenParameterSync() {
  const {
    mediaType,
    selectedModelCombo,
    selectedModelInfo,
    paramRules,
    syncActiveTypeIncludeContext,
    syncMiniMaxMusicMode,
  } = useMediaGenParameterState();
  watch(
    () => [mediaType.value, selectedModelCombo.value] as const,
    () => {
      syncActiveTypeIncludeContext(false);
      syncMiniMaxMusicMode();

      if (!selectedModelCombo.value) return;

      const ruleKeys = paramRules.value ? Object.keys(paramRules.value) : [];
      const modelInfo = selectedModelInfo.value;
      const payload = {
        mediaType: mediaType.value,
        modelCombo: selectedModelCombo.value,
        profileId: modelInfo?.profile?.id,
        profileName: modelInfo?.profile?.name,
        profileType: modelInfo?.profile?.type,
        modelId: modelInfo?.modelId,
        modelFound: !!modelInfo?.model,
        hasMediaGenParams: ruleKeys.length > 0,
        mediaGenParamKeys: ruleKeys,
      };

      if (modelInfo?.model && ruleKeys.length === 0) {
        logger.warn("当前生成模型没有媒体生成参数规则", payload);
      } else {
        logger.info("媒体生成参数面板模型状态", payload);
      }
    },
    { immediate: true }
  );
}
