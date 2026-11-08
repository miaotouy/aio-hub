// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface EnvironmentRuntimeSettings {
  javascriptCommand?: string;
  pythonCommand?: string;
  shellCommand?: string;
  powershellCommand?: string;
}

export interface DocumentConverterEnvironmentSettings {
  libreOfficePath?: string;
  abiWordPath?: string;
}

export interface EnvironmentSettings {
  ffmpegPath?: string;
  ffprobePath?: string;
  gitPath?: string;
  runtimes?: EnvironmentRuntimeSettings;
  documentConverters?: DocumentConverterEnvironmentSettings;
}

export const defaultEnvironmentSettings: EnvironmentSettings = {
  ffmpegPath: "ffmpeg",
  ffprobePath: "ffprobe",
  gitPath: "git",
  runtimes: {
    javascriptCommand: "",
    pythonCommand: "",
    shellCommand: "",
    powershellCommand: "",
  },
  documentConverters: {
    libreOfficePath: "",
    abiWordPath: "",
  },
};
