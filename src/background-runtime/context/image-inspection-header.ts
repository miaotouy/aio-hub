// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0

interface ImageHeader {
  format: "png" | "jpeg" | "webp" | "gif" | "bmp";
  width: number;
  height: number;
  // True when the encoded format declares alpha, even if decoded pixels are opaque.
  alpha: boolean;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function checkImageSize(width: number, height: number) {
  if (!width || !height) throw new Error("图片尺寸无效");
  if (Math.max(width, height) > 32768 || width * height > 32 * 1024 ** 2)
    throw new Error(
      "图片像素过多，请缩小到 32 Mi 像素以内且单边不超过 32768 像素"
    );
}

// Canvas sniffs SVG inside the embedded provenance thumbnail before decoding PNG.
// Only the in-memory decoder input omits caBX. The source and delivered original stay intact.
export function pngForCanvas(bytes: Buffer) {
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const kind = bytes.toString("latin1", offset + 4, offset + 8);
    if (kind === "IDAT" || kind === "IEND") break;
    const end = offset + 12 + bytes.readUInt32BE(offset);
    if (kind === "caBX" && end <= bytes.length)
      return Buffer.concat([bytes.subarray(0, offset), bytes.subarray(end)]);
    offset = end;
  }
  return bytes;
}

function pngHeader(bytes: Buffer): ImageHeader | undefined {
  if (bytes.length < 33 || bytes.toString("latin1", 12, 16) !== "IHDR") return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  let alpha = bytes[25] === 4 || bytes[25] === 6;
  for (let offset = 33; !alpha && offset + 12 <= bytes.length;) {
    const kind = bytes.toString("latin1", offset + 4, offset + 8);
    if (kind === "IDAT" || kind === "IEND") break;
    alpha = kind === "tRNS";
    offset += 12 + bytes.readUInt32BE(offset);
  }
  return { format: "png", width, height, alpha };
}

function jpegHeader(bytes: Buffer): ImageHeader | undefined {
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) break;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc &&
      size >= 8
    ) {
      return {
        format: "jpeg",
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
        alpha: false,
      };
    }
    offset += size;
  }
}

function webpHeader(bytes: Buffer): ImageHeader | undefined {
  if (bytes.length < 25) return;
  const kind = bytes.toString("latin1", 12, 16);
  if (kind === "VP8X" && bytes.length >= 30)
    return {
      format: "webp",
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
      alpha: Boolean(bytes[20] & 0x10),
    };
  if (kind === "VP8L" && bytes[20] === 0x2f) {
    const fields = bytes.readUInt32LE(21);
    return {
      format: "webp",
      width: 1 + (fields & 0x3fff),
      height: 1 + ((fields >>> 14) & 0x3fff),
      alpha: Boolean(fields & 0x10000000),
    };
  }
  if (kind === "VP8 " && bytes.length >= 30)
    return {
      format: "webp",
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
      alpha: false,
    };
}

function gifHeader(bytes: Buffer): ImageHeader | undefined {
  if (bytes.length < 13) return;
  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  const packed = bytes[10];
  let offset = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  let alpha = false;
  // Extensions precede the first image descriptor. Skip their length-prefixed blocks.
  while (bytes[offset] === 0x21 && offset + 2 < bytes.length) {
    const label = bytes[offset + 1];
    offset += 2;
    if (label === 0xf9 && bytes[offset] === 4)
      alpha = Boolean(bytes[offset + 1] & 1);
    if (label === 0x01) alpha = false; // Plain text consumes a pending graphics control extension.
    while (offset < bytes.length) {
      const size = bytes[offset++];
      if (!size) break;
      offset += size;
    }
  }
  return { format: "gif", width, height, alpha };
}

function bmpHeader(bytes: Buffer): ImageHeader | undefined {
  if (bytes.length < 26) return;
  const dibSize = bytes.readUInt32LE(14);
  if (dibSize === 12)
    return {
      format: "bmp",
      width: bytes.readUInt16LE(18),
      height: bytes.readUInt16LE(20),
      alpha: false,
    };
  if (dibSize < 40 || 14 + dibSize > bytes.length) return;
  const compression = bytes.readUInt32LE(30);
  return {
    format: "bmp",
    width: Math.max(0, bytes.readInt32LE(18)),
    height: Math.abs(bytes.readInt32LE(22)),
    alpha:
      compression === 6 ||
      (compression === 3 && dibSize >= 56 && bytes.readUInt32LE(66) !== 0),
  };
}

export function readImageHeader(bytes: Buffer): ImageHeader {
  let header: ImageHeader | undefined;
  if (bytes.subarray(0, 8).equals(pngSignature)) header = pngHeader(bytes);
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) header = jpegHeader(bytes);
  else if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  )
    header = webpHeader(bytes);
  else if (["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6)))
    header = gifHeader(bytes);
  else if (bytes[0] === 0x42 && bytes[1] === 0x4d) header = bmpHeader(bytes);
  else throw new Error("图片检视支持 PNG、JPEG、WebP、GIF 和 BMP");

  if (!header) throw new Error("图片文件损坏或格式无法解码");
  checkImageSize(header.width, header.height);
  return header;
}
