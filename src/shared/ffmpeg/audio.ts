// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** 首个容器用于自动命名，首个匹配的编码器用于手动切换容器。 */
export const audioFormats = [
  { encoder: "aac", label: "AAC", containers: ["m4a", "aac"] },
  { encoder: "libmp3lame", label: "MP3", containers: ["mp3"] },
  { encoder: "libopus", label: "Opus", containers: ["ogg", "opus"] },
  { encoder: "libvorbis", label: "Vorbis", containers: ["ogg"] },
  { encoder: "flac", label: "FLAC · 无损", containers: ["flac"] },
  { encoder: "alac", label: "ALAC · 无损", containers: ["m4a"] },
  { encoder: "pcm_s16le", label: "PCM · 16 位", containers: ["wav"] },
  { encoder: "pcm_s24le", label: "PCM · 24 位", containers: ["wav"] },
  { encoder: "pcm_f32le", label: "PCM · 32 位浮点", containers: ["wav"] },
  { encoder: "ac3", label: "AC-3", containers: ["ac3"] },
  { encoder: "eac3", label: "E-AC-3", containers: ["eac3"] },
];

export function usesAudioBitrate(encoder?: string) {
  return (
    encoder &&
    !["none", "copy", "flac", "alac"].includes(encoder) &&
    !encoder.startsWith("pcm_")
  );
}

export function supportsAudioCover(ext: string) {
  return ["m4a", "mp3", "flac"].includes(ext.toLowerCase());
}
