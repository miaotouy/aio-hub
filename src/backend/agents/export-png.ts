// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i;
  for (let b = 0; b < 8; b++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});
const crc = (bytes: Uint8Array) => {
  let n = 0xffffffff;
  for (const b of bytes) n = (n >>> 8) ^ table[(n ^ b) & 255];
  return (n ^ 0xffffffff) >>> 0;
};
export const isPng = (bytes: Uint8Array) =>
  bytes.byteLength >= 8 && signature.equals(bytes.subarray(0, 8));
/** Preserve image chunks, replace earlier AIO bundles, and reject truncated/invalid chunk framing. */
export function embedAgentBundle(preview: Uint8Array, zip: Uint8Array): Buffer {
  const image = Buffer.from(
    preview.buffer,
    preview.byteOffset,
    preview.byteLength
  );
  if (!isPng(image)) throw Error("请选择有效的 PNG、JPEG 或 WebP 预览图");
  const chunks: Buffer[] = [signature];
  let offset = 8,
    hasImage = false,
    ended = false,
    count = 0;
  while (offset < image.length) {
    if (++count > 65536 || offset + 12 > image.length)
      throw Error("PNG 预览图数据无效");
    const size = image.readUInt32BE(offset),
      end = offset + size + 12;
    if (end > image.length) throw Error("PNG 预览图数据不完整");
    const type = image.toString("ascii", offset + 4, offset + 8);
    if (
      crc(image.subarray(offset + 4, end - 4)) !== image.readUInt32BE(end - 4)
    )
      throw Error("PNG 预览图校验失败，请重新选择图片");
    if (offset === 8) {
      if (type !== "IHDR" || size !== 13) throw Error("PNG 预览图缺少图像信息");
      const width = image.readUInt32BE(offset + 8),
        height = image.readUInt32BE(offset + 12);
      if (!width || !height || width * height > 32 * 1024 * 1024)
        throw Error("预览图像素过多，请缩小图片后导出");
    } else if (type === "IHDR") throw Error("PNG 预览图包含重复图像信息");
    if (type === "IDAT") hasImage = true;
    if (type === "IEND") {
      if (size || end !== image.length || !hasImage)
        throw Error("PNG 预览图结束标记无效");
      const text = Buffer.from(
        JSON.stringify({
          version: 1,
          type: "AIO_Agent_Bundle",
          compressed: true,
          data: Buffer.from(zip).toString("base64"),
        }),
        "utf8"
      ).toString("base64");
      const data = Buffer.from("aiob\0" + text, "ascii");
      const chunk = Buffer.alloc(data.length + 12);
      chunk.writeUInt32BE(data.length, 0);
      chunk.write("tEXt", 4, "ascii");
      data.copy(chunk, 8);
      chunk.writeUInt32BE(crc(chunk.subarray(4, -4)), chunk.length - 4);
      chunks.push(chunk, image.subarray(offset, end));
      ended = true;
      break;
    }
    const oldBundle =
      ["tEXt", "zTXt", "iTXt"].includes(type) &&
      size >= 5 &&
      image.toString("ascii", offset + 8, offset + 13) === "aiob\0";
    if (!oldBundle) chunks.push(image.subarray(offset, end));
    offset = end;
  }
  if (!ended) throw Error("PNG 预览图缺少结束标记");
  return Buffer.concat(chunks);
}
