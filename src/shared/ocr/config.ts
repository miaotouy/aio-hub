// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { DEFAULT_SLICER_CONFIG } from "./image-slice-plan";
import type {
  SmartOcrConfig,
  OcrEngineConfig,
} from "../../tools/smart-ocr/types";
// 默认配置
export const defaultSmartOcrConfig: SmartOcrConfig = {
  currentEngineType: "tesseract",
  engineConfigs: {
    tesseract: {
      name: "Tesseract.js",
      language: "chi_sim+eng",
      concurrency: 4,
    },
    native: {
      name: "Native OCR",
    },
    vlm: {
      name: "Vision Language Model",
      profileId: "",
      modelId: "",
      prompt: "请识别图片中的所有文字内容，直接输出文字，不要添加任何解释。",
      temperature: 0.3,
      maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      concurrency: 3,
      delay: 0,
    },
    cloud: {
      name: "Cloud OCR",
      activeProfileId: "", // 默认未选中任何云端服务
    },
    plugin: {
      pluginId: "",
      contributionId: "",
    },
  },
  slicerConfig: { ...DEFAULT_SLICER_CONFIG },
  version: "2.0.0",
};

export const getCurrentEngineConfig = (
  config: SmartOcrConfig
): OcrEngineConfig => {
  const { currentEngineType, engineConfigs } = config;

  switch (currentEngineType) {
    case "tesseract":
      return {
        type: "tesseract",
        ...engineConfigs.tesseract,
      };
    case "native":
      return {
        type: "native",
        ...engineConfigs.native,
      };
    case "vlm":
      return {
        type: "vlm",
        ...engineConfigs.vlm,
      };
    case "cloud":
      return {
        type: "cloud",
        ...engineConfigs.cloud,
      };
    case "plugin":
      return {
        type: "plugin",
        ...engineConfigs.plugin,
      };
  }
};
