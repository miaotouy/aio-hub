// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, reactive } from "vue";
import { mount } from "@vue/test-utils";
import ElementPlus, { ElInputNumber } from "element-plus";
import { createDefaultMediaTypeConfig } from "../utils/mediaParameterDefaults";
import type { MediaGenerationConfig } from "../types";
import type { LlmProfile } from "@/types/llm-profiles";

const mocks = vi.hoisted(() => ({
  store: null as unknown as { currentConfig: MediaGenerationConfig },
  profiles: [] as LlmProfile[],
  patchProfileModel: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../stores/mediaGenStore", () => ({
  useMediaGenStore: () => mocks.store,
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    getProfileById: (id: string) =>
      mocks.profiles.find((profile) => profile.id === id),
    patchProfileModel: mocks.patchProfileModel,
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { error: mocks.error },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("../composables/useMediaGenDiagnostics", () => ({
  useMediaGenDiagnostics: () => ({ exportDiagnostics: vi.fn() }),
}));
import ModelParameterFields from "../components/ModelParameterFields.vue";
import {
  useMediaGenParameterState,
  useMediaGenParameterSync,
} from "../composables/useMediaGenParameterState";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.patchProfileModel.mockResolvedValue(undefined);
  mocks.store = reactive({
    currentConfig: {
      activeType: "image",
      includeContext: false,
      types: {
        image: createDefaultMediaTypeConfig("image"),
        video: createDefaultMediaTypeConfig("video"),
        speech: createDefaultMediaTypeConfig("speech"),
        music: createDefaultMediaTypeConfig("music"),
      },
    },
  });
  mocks.profiles = [
    {
      id: "test",
      type: "openai",
      models: [
        {
          id: "first",
          name: "First",
          capabilities: { imageGeneration: true },
          mediaGenParams: {
            size: { mode: "free", default: "2048x2048" },
            steps: { supported: true, default: 30 },
            outputFormat: { supported: true, default: "png" },
            style: { supported: false },
          },
        },
        {
          id: "second",
          name: "Second",
          capabilities: { imageGeneration: true },
          mediaGenParams: {
            steps: { supported: true, default: 40 },
            outputFormat: { supported: false },
            style: { supported: false },
          },
        },
        {
          id: "music-cover",
          name: "Cover",
          capabilities: { musicGeneration: true },
        },
      ],
    } as LlmProfile,
  ];
});

describe("媒体参数共享状态", () => {
  it("两处表单共享读写；选模型和恢复默认清理旧字段并使用模型默认值", () => {
    const sidebar = useMediaGenParameterState();
    const composer = useMediaGenParameterState();
    sidebar.selectedModelCombo.value = "test:first";
    expect(composer.params.value.steps).toBe(30);
    expect(composer.params.value.size).toBe("2048x2048");
    composer.params.value.steps = 50;
    composer.params.value.negativePrompt = "模糊";
    expect(sidebar.params.value.steps).toBe(50);
    composer.resetActiveModelParams();
    expect(sidebar.params.value.steps).toBe(30);
    expect(sidebar.params.value.negativePrompt).toBe("");
    expect(sidebar.params.value.style).toBeUndefined();
    composer.params.value.negativePrompt = "模糊";
    composer.params.value.instructions = "轻声朗读";
    sidebar.selectedModelCombo.value = "test:second";
    expect(composer.params.value.steps).toBe(40);
    expect(composer.params.value.outputFormat).toBeUndefined();
    expect(composer.params.value.output_format).toBeUndefined();
    expect(composer.params.value.negativePrompt).toBe("模糊");
    expect(composer.params.value.instructions).toBe("轻声朗读");
    expect(composer.selectedModelCombo.value).toBe("test:second");
  });

  it("无参数规则的音乐模型切换保留歌词和翻唱结果，显式恢复默认再清空", () => {
    mocks.profiles[0].type = "minimax-music";
    mocks.profiles[0].models.push({
      id: "music-cover-free",
      name: "Cover Free",
      capabilities: { musicGeneration: true },
    });
    const state = useMediaGenParameterState();
    state.mediaType.value = "music";
    state.selectedModelCombo.value = "test:music-cover";
    const preprocessResult = {
      sourceKey: "https://example.com/reference.mp3",
      coverFeatureId: "cover-feature",
      formattedLyrics: "提取的歌词",
    };
    Object.assign(state.params.value, {
      lyrics_source: "manual",
      lyrics: "手填歌词",
      audio_url: preprocessResult.sourceKey,
      cover_workflow: "two_step",
      cover_reference_mode: "feature",
      cover_feature_id: preprocessResult.coverFeatureId,
      cover_preprocess_result: preprocessResult,
    });
    state.selectedModelCombo.value = "test:music-cover-free";
    expect(state.params.value).toMatchObject({
      minimax_music_mode: "cover",
      lyrics_source: "manual",
      lyrics: "手填歌词",
      audio_url: preprocessResult.sourceKey,
      cover_workflow: "two_step",
      cover_reference_mode: "feature",
      cover_feature_id: preprocessResult.coverFeatureId,
      cover_preprocess_result: preprocessResult,
    });
    state.resetActiveModelParams();
    expect(state.params.value).toMatchObject({
      minimax_music_mode: "cover",
      lyrics: "",
      cover_feature_id: "",
      cover_preprocess_result: null,
    });
  });

  it.each(["image", "video"] as const)(
    "%s 自动尺寸保持请求值，切换自定义后宽高编辑写回请求参数",
    async (mediaType) => {
      mocks.profiles[0].models[0].mediaGenParams!.size!.default = "auto";
      const state = useMediaGenParameterState();
      state.mediaType.value = mediaType;
      state.selectedModelCombo.value = "test:first";
      const wrapper = mount(ModelParameterFields, {
        props: { layout: mediaType === "image" ? "sidebar" : "compact" },
        global: { plugins: [ElementPlus] },
      });
      try {
        expect(state.params.value.size).toBe("auto");
        expect(
          wrapper.find(".size-control-row").findAllComponents(ElInputNumber)
        ).toHaveLength(0);
        await wrapper.find(".size-control-row button").trigger("click");
        const dimensions = wrapper
          .find(".size-control-row")
          .findAllComponents(ElInputNumber);
        expect(dimensions).toHaveLength(2);
        expect(dimensions[0].props("modelValue")).toBe(1024);
        expect(dimensions[1].props("modelValue")).toBe(1024);
        await dimensions[0].get("input").setValue("1536");
        expect(state.params.value.size).toBe("1536x1024");
        const previewAspectRatio = () => {
          const rectangle = wrapper.get(".size-ratio-preview rect");
          return (
            Number(rectangle.attributes("width")) /
            Number(rectangle.attributes("height"))
          );
        };
        expect(previewAspectRatio()).toBeCloseTo(1536 / 1024);
        await wrapper.get(".swap-btn").trigger("click");
        expect(state.params.value.size).toBe("1024x1536");
        expect(previewAspectRatio()).toBeCloseTo(1024 / 1536);
        state.resetActiveModelParams();
        await nextTick();
        expect(state.params.value.size).toBe("auto");
        expect(
          wrapper.find(".size-control-row").findAllComponents(ElInputNumber)
        ).toHaveLength(0);
      } finally {
        wrapper.unmount();
      }
    }
  );

  it("工作台同步恢复各类型上下文，并在无侧栏时修正翻唱模式", async () => {
    const scope = effectScope();
    const state = scope.run(() => {
      useMediaGenParameterSync();
      return useMediaGenParameterState();
    })!;
    state.selectedModelCombo.value = "test:first";
    state.includeContext.value = true;
    state.mediaType.value = "video";
    await nextTick();
    expect(state.includeContext.value).toBe(false);
    state.mediaType.value = "image";
    await nextTick();
    expect(state.includeContext.value).toBe(true);
    mocks.profiles[0].type = "minimax-music";
    state.mediaType.value = "music";
    state.selectedModelCombo.value = "test:music-cover";
    await nextTick();
    expect(state.params.value.minimax_music_mode).toBe("cover");
    state.params.value.lyrics = "手填歌词";
    state.resetActiveModelParams();
    expect(state.params.value.minimax_music_mode).toBe("cover");
    expect(state.params.value.lyrics).toBe("");
    scope.stop();
  });

  it("上下文保存失败给出提示，当前会话仍保留操作结果", async () => {
    mocks.patchProfileModel.mockRejectedValue(new Error("保存失败"));
    const state = useMediaGenParameterState();
    state.selectedModelCombo.value = "test:first";
    state.includeContext.value = true;
    await nextTick();
    expect(mocks.error).toHaveBeenCalledWith("保存上下文开关失败");
    expect(state.includeContext.value).toBe(true);
    expect(mocks.patchProfileModel).toHaveBeenCalledWith("test", "first", {
      capabilities: { iterativeRefinement: true },
    });
  });
});
