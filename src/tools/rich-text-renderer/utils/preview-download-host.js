// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
// This module also runs verbatim in the standalone browser document.
const types = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  json: "application/json",
};
async function checkedFile(name, blob) {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 180 ||
    /[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name) ||
    /^(?:con|prn|aux|nul|(?:com|lpt)[1-9])\./i.test(name)
  )
    throw Error("请使用有效的文件名");
  const ext = name.toLowerCase().match(/\.([a-z]+)$/)?.[1];
  const mime = Object.hasOwn(types, ext) && types[ext];
  if (!mime) throw Error("支持 PNG、JPEG、GIF、WebP、TXT 和 JSON 文件");
  if (!(blob instanceof Blob) || !blob.size || blob.size > 16 * 1024 * 1024)
    throw Error("请选择大小在 16 MB 以内的非空文件");
  const declared = blob.type.split(";")[0].toLowerCase();
  if (declared && declared !== "application/octet-stream" && declared !== mime)
    throw Error("文件类型与扩展名不符");
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const head = String.fromCharCode(...bytes);
  if (mime.startsWith("image/")) {
    const matches = {
      png: head.startsWith("\x89PNG\r\n\x1a\n"),
      jpeg: head.startsWith("\xff\xd8\xff"),
      gif: /^GIF8[79]a/.test(head),
      webp: head.startsWith("RIFF") && head.slice(8, 12) === "WEBP",
    };
    if (!matches[mime.slice(6)]) throw Error("图片内容与扩展名不符");
    try {
      const thumbnail = await createImageBitmap(blob, {
        resizeWidth: 1,
        resizeHeight: 1,
      });
      thumbnail.close();
    } catch {
      throw Error("图片无法解码，请重新生成");
    }
  } else {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await blob.arrayBuffer()
      );
      if (text.includes("\x00")) throw Error();
      if (ext === "json") JSON.parse(text);
    } catch {
      throw Error(ext === "json" ? "JSON 内容无效" : "文件内容不是 UTF-8 文本");
    }
  }
  return blob.slice(0, blob.size, mime);
}

/** A sandboxed document cannot download directly. Only the host-owned link can publish one file. */
export function installPreviewDownloads(frame) {
  let notice,
    objectUrl,
    pending = false,
    generation = 0;
  function clear() {
    ++generation;
    pending = false;
    notice?.remove();
    notice = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  async function receive(event) {
    if (
      event.source !== frame.contentWindow ||
      event.data?.type !== "preview-download" ||
      pending
    )
      return;
    pending = true;
    const version = generation;
    const { name, blob, error } = event.data;
    const box = document.createElement("div");
    box.className = "preview-download-notice";
    try {
      if (error)
        throw Error(
          error === "too-large"
            ? "文件超过 16 MB，请缩小后重试"
            : "读取下载内容失败，请选择页面生成的本地文件"
        );
      const file = await checkedFile(name, blob);
      if (version !== generation) return;
      const link = document.createElement("a");
      link.href = objectUrl = URL.createObjectURL(file);
      link.download = name;
      link.textContent = `保存 ${name}`;
      let consumed = false;
      link.onclick = (event) => {
        if (!event.isTrusted || consumed) {
          event.preventDefault();
          return;
        }
        consumed = true;
        setTimeout(() => {
          if (version === generation) clear();
        }, 0);
      };
      box.append(link);
    } catch (err) {
      box.textContent = err.message;
    }
    if (version !== generation) return;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.onclick = clear;
    box.append(close);
    frame.after(box);
    notice = box;
    box.scrollIntoView?.({ block: "nearest" });
  }
  frame.addEventListener("load", clear);
  window.addEventListener("message", receive);
  return () => {
    window.removeEventListener("message", receive);
    frame.removeEventListener("load", clear);
    clear();
  };
}
