// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type AnimatedImageMime = "image/gif" | "image/webp";

function gifColorTableLength(flags: number): number {
  return flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
}

function hasMultipleGifFrames(bytes: Uint8Array): boolean {
  if (bytes.length < 13) return false;
  let offset = 13 + gifColorTableLength(bytes[10]);
  let firstFrame = false;
  while (offset < bytes.length) {
    const block = bytes[offset++];
    if (block === 0x2c) {
      if (offset + 9 >= bytes.length) return false;
      if (firstFrame) return true;
      firstFrame = true;
      offset += 10 + gifColorTableLength(bytes[offset + 8]);
    } else if (block === 0x21) {
      offset++; // Extension label.
    } else {
      return false; // Trailer or invalid block.
    }
    // Image data and extensions are chains of length-prefixed sub-blocks.
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (length === 0) break;
      offset += length;
    }
  }
  return false;
}

export function animatedImageMime(
  bytes: Uint8Array
): AnimatedImageMime | undefined {
  const decoder = new TextDecoder();
  // An extended WebP begins with VP8X. Its animation flag is bit 1.
  if (
    decoder.decode(bytes.subarray(0, 4)) === "RIFF" &&
    decoder.decode(bytes.subarray(8, 16)) === "WEBPVP8X" &&
    (bytes[20] & 0x02)
  ) {
    return "image/webp";
  }

  if (
    /^GIF8[79]a$/.test(decoder.decode(bytes.subarray(0, 6))) &&
    hasMultipleGifFrames(bytes)
  ) {
    return "image/gif";
  }
}
