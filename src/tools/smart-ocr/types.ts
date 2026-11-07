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
 * OCR引擎类型
 */
export type OcrEngineType = "tesseract" | "native" | "vlm" | "cloud" | "plugin";

/**
 * OCR引擎配置
 */
export type OcrEngineConfig =
  | {
      type: "tesseract";
      name: string;
      language: string;
      concurrency?: number; // 并发 Worker 数量
    }
  | {
      type: "native";
      name: string;
    }
  | {
      type: "vlm";
      name: string;
      profileId: string; // 对应 LlmProfile 的 id
      modelId: string; // 对应 LlmModelInfo 的 id
      prompt: string; // OCR 提示词
      temperature?: number; // 温度参数
      maxTokens?: number; // 最大 token 数
      concurrency?: number; // 并发数
      delay?: number; // 请求延迟（毫秒）
    }
  | {
      type: "cloud";
      name: string;
      activeProfileId: string; // 当前选中的云端 OCR 服务配置 ID
    }
  | {
      type: "plugin";
      pluginId: string;
      contributionId: string;
      modelProfile?: string;
      language?: string;
    };

/**
 * Tesseract 引擎配置
 */
export interface TesseractEngineConfig {
  name: string;
  language: string;
  concurrency?: number; // 并发 Worker 数量，默认 4
}

/**
 * Native 引擎配置
 */
export interface NativeEngineConfig {
  name: string;
}

/**
 * VLM 引擎配置
 */
export interface VlmEngineConfig {
  name: string;
  profileId: string;
  modelId: string;
  prompt: string;
  temperature: number;
  maxTokens: number;
  concurrency: number; // 并发数
  delay: number; // 请求延迟（毫秒）
}

/**
 * Cloud 引擎配置
 */
export interface CloudEngineConfig {
  name: string;
  activeProfileId: string; // 当前选中的云端 OCR 服务配置 ID
}

/**
 * 插件 OCR 引擎配置
 */
export interface PluginOcrEngineConfig {
  pluginId: string;
  contributionId: string;
  modelProfile?: string;
  language?: string;
}

/**
 * 所有引擎的配置集合
 */
export interface EngineConfigs {
  tesseract: TesseractEngineConfig;
  native: NativeEngineConfig;
  vlm: VlmEngineConfig;
  cloud: CloudEngineConfig;
  plugin: PluginOcrEngineConfig;
}

/**
 * 上传的图片信息
 */
export interface UploadedImage {
  id: string;
  file: File;
  img: HTMLImageElement;
  name: string;
  size: number;
  dataUrl: string;
}

/**
 * 图片块信息
 */
export interface ImageBlock {
  id: string;
  imageId: string; // 所属图片ID
  canvas: HTMLCanvasElement;
  dataUrl: string;
  /** 本地临时图片路径（零拷贝传输时使用） */
  path?: string;
  startY: number;
  endY: number;
  width: number;
  height: number;
}

/**
 * OCR识别结果
 */
export interface OcrResult {
  blockId: string;
  imageId: string; // 所属图片ID
  text: string;
  confidence?: number;
  boxes?: Array<{
    text?: string;
    confidence?: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  lines?: Array<{
    text: string;
    score: number;
    bbox: number[][];
  }>;
  status: "pending" | "processing" | "success" | "error" | "cancelled";
  error?: string;
  ignored?: boolean; // 是否被忽略（复制时跳过）
}

/**
 * 智能切图配置
 */
export interface SlicerConfig {
  enabled: boolean;
  aspectRatioThreshold: number; // 长宽比阈值，超过此值才触发切图
  blankThreshold: number; // 空白行判定灵敏度：Otsu 自动阈值的系数（0-1，越小越严格）
  minBlankHeight: number; // 最小空白横带高度（像素）
  minCutHeight: number; // 最小切割块高度（像素），小于此高度的块会被跳过
  cutLineOffset: number; // 切割线偏移（-1到1，0为居中，负值向上偏移，正值向下偏移）
}

/**
 * 切割线信息
 */
export interface CutLine {
  y: number; // Y坐标
  height: number; // 空白区域高度
}

/**
 * OCR 历史记录索引项 (用于列表快速展示)
 */
export interface OcrHistoryIndexItem {
  id: string;
  assetId: string; // 关联图片的 assetId
  assetPath: string; // 关联图片的相对路径
  assetMimeType: string; // 关联图片的MIME类型
  engine: OcrEngineType;
  createdAt: string;
  textPreview: string; // 识别文本的简短预览
  engineDetail?: string; // 引擎详细信息（如模型名称、语言等）
}

/**
 * OCR 历史记录完整数据
 */
export interface OcrHistoryRecord {
  id: string;
  assetId: string;
  assetPath: string; // 关联图片的相对路径
  assetMimeType: string; // 关联图片的MIME类型
  engine: OcrEngineType;
  engineConfig: OcrEngineConfig; // 完整的引擎配置
  results: OcrResult[]; // 完整的识别结果数组
  createdAt: string;
}

export interface SmartOcrConfig {
  // 当前选择的引擎类型
  currentEngineType: OcrEngineType;
  // 所有引擎的配置（按类型分别存储）
  engineConfigs: EngineConfigs;
  // 智能切图配置
  slicerConfig: SlicerConfig;
  // 配置版本
  version: string;
}
