// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type AnimatedImageMime = "image/gif" | "image/webp";

export function needsAnimationCheck(mime: string, animated?: boolean) {
  return (
    animated === undefined &&
    (mime === "image/gif" || mime === "image/webp" || mime === "image/apng")
  );
}

function gifColorTableLength(flags: number): number {
  return flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
}

/** Scan GIF blocks up to the second frame without buffering the first frame's pixels. */
export function createGifFrameProbe() {
  let offset = 10; // Logical screen descriptor flags.
  let frames = 0;
  let stage: "screen" | "block" | "image" | "data" = "screen";
  return (bytes: Uint8Array): boolean | undefined => {
    while (offset < bytes.length) {
      const value = bytes[offset++];
      if (stage === "screen") {
        offset += 2 + gifColorTableLength(value);
        stage = "block";
      } else if (stage === "image") {
        // Local color table followed by the LZW minimum code size.
        offset += gifColorTableLength(value) + 1;
        stage = "data";
      } else if (stage === "data") {
        // Extensions and image data both end with a zero-length sub-block.
        if (!value) stage = "block";
        else offset += value;
      } else if (value === 0x21) {
        offset++; // Extension label.
        stage = "data";
      } else if (value === 0x2c) {
        if (++frames === 2) return true;
        offset += 8; // Position and dimensions.
        stage = "image";
      } else {
        return false; // Trailer or invalid block.
      }
    }
    offset -= bytes.length;
  };
}

export function animatedImageMime(
  bytes: Uint8Array
): AnimatedImageMime | undefined {
  const decoder = new TextDecoder();
  // An extended WebP begins with VP8X. Its animation flag is bit 1.
  if (
    decoder.decode(bytes.subarray(0, 4)) === "RIFF" &&
    decoder.decode(bytes.subarray(8, 16)) === "WEBPVP8X" &&
    bytes[20] & 0x02
  ) {
    return "image/webp";
  }

  if (
    /^GIF8[79]a$/.test(decoder.decode(bytes.subarray(0, 6))) &&
    createGifFrameProbe()(bytes)
  ) {
    return "image/gif";
  }
}
