// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { WPS_MIME } from "./wps";
export const MIME_TYPE_MAP: Record<string, string> = {
  // 图片
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tiff: "image/tiff",
  tif: "image/tiff",
  avif: "image/avif",

  // 音频
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",

  // 视频
  mp4: "video/mp4",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  flv: "video/x-flv",

  // 文档
  pdf: "application/pdf",
  odt: "application/vnd.oasis.opendocument.text",
  ott: "application/vnd.oasis.opendocument.text-template",
  fodt: "application/vnd.oasis.opendocument.text-flat-xml",
  wps: WPS_MIME,
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",

  // 文本和标记语言
  txt: "text/plain",
  text: "text/plain",
  log: "text/plain",
  ass: "text/x-ass",
  ssa: "text/x-ssa",
  srt: "text/x-srt",
  vtt: "text/vtt",
  lrc: "text/plain",
  cfg: "text/plain",
  conf: "text/plain",
  ini: "text/plain",
  env: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  rst: "text/x-rst",
  adoc: "text/asciidoc",
  asciidoc: "text/asciidoc",
  xml: "text/xml",
  html: "text/html",
  htm: "text/html",
  xhtml: "application/xhtml+xml",
  tex: "text/x-tex",
  latex: "text/x-tex",
  bib: "text/x-bibtex",
  sty: "text/x-tex",
  cls: "text/x-tex",

  // 数据格式
  json: "application/json",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/toml",
  csv: "text/csv",
  tsv: "text/tab-separated-values",

  // 编程语言
  js: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  py: "text/x-python",
  pyw: "text/x-python",
  pyi: "text/x-python",
  rb: "text/x-ruby",
  php: "text/x-php",
  java: "text/x-java",
  kt: "text/x-kotlin",
  kts: "text/x-kotlin",
  c: "text/x-c",
  cpp: "text/x-c++",
  cc: "text/x-c++",
  cxx: "text/x-c++",
  h: "text/x-c",
  hpp: "text/x-c++",
  hxx: "text/x-c++",
  cs: "text/x-csharp",
  go: "text/x-go",
  rs: "text/x-rust",
  swift: "text/x-swift",
  m: "text/x-objectivec",
  mm: "text/x-objectivec",
  scala: "text/x-scala",
  lua: "text/x-lua",
  perl: "text/x-perl",
  pl: "text/x-perl",
  r: "text/x-r",
  sh: "text/x-sh",
  bash: "text/x-sh",
  zsh: "text/x-sh",
  fish: "text/x-sh",
  ps1: "text/x-powershell",
  bat: "text/x-batch",
  cmd: "text/x-batch",

  // Web
  css: "text/css",
  scss: "text/x-scss",
  sass: "text/x-sass",
  less: "text/x-less",
  styl: "text/x-stylus",
  vue: "text/x-vue",
  svelte: "text/x-svelte",
  astro: "text/x-astro",

  // 配置和脚本
  gitignore: "text/plain",
  dockerignore: "text/plain",
  editorconfig: "text/plain",
  makefile: "text/x-makefile",
  cmake: "text/x-cmake",
  gradle: "text/x-gradle",

  // 其他
  sql: "text/x-sql",
  graphql: "text/x-graphql",
  proto: "text/x-protobuf",
  thrift: "text/x-thrift",
};

const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/html",
  "text/css",
  "text/javascript",
  "text/typescript",
  "application/json",
  "application/xml",
  "text/xml",
  "text/yaml",
  "text/toml",
  "text/csv",
  // 编程语言
  "text/x-python",
  "text/x-java",
  "text/x-c",
  "text/x-c++",
  "text/x-csharp",
  "text/x-go",
  "text/x-rust",
  "text/x-ruby",
  "text/x-php",
  "text/x-sh",
  "text/x-powershell",
  "text/x-batch",
  // Web
  "text/x-scss",
  "text/x-sass",
  "text/x-less",
  "text/x-vue",
  "text/x-svelte",
  "text/x-ass",
  "text/x-ssa",
  "text/x-srt",
  "text/vtt",
]);

export function getPossibleExtensions(fileName: string): string[] {
  const parts = fileName.toLowerCase().split(".");
  if (parts.length <= 1) return [];

  const extensions: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    extensions.push(parts.slice(i).join("."));
  }
  return extensions;
}

export function getExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot === -1) return "";
  return fileName.slice(lastDot + 1).toLowerCase();
}

export function isTextMimeType(mimeType: string): boolean {
  return TEXT_MIME_TYPES.has(mimeType) || mimeType.startsWith("text/");
}

export function isTextFile(fileName: string, mimeType: string): boolean {
  // 检查 MIME 类型
  if (isTextMimeType(mimeType)) {
    return true;
  }

  // 检查扩展名（支持多级后缀）
  const extensions = getPossibleExtensions(fileName);
  for (const ext of extensions) {
    const extMime = MIME_TYPE_MAP[ext];
    if (extMime && isTextMimeType(extMime)) {
      return true;
    }
  }

  return false;
}

export function inferMimeTypeFromExtension(fileName: string): string {
  const extensions = getPossibleExtensions(fileName);

  // 从长到短尝试匹配（优先匹配 .tar.gz 而不是 .gz）
  for (const ext of extensions) {
    if (MIME_TYPE_MAP[ext]) {
      return MIME_TYPE_MAP[ext];
    }
  }

  // 如果都不匹配，尝试最后一个扩展名（虽然上面已经涵盖了，但这里作为兜底逻辑清晰一点）
  const lastExt = getExtension(fileName);
  return MIME_TYPE_MAP[lastExt] || "application/octet-stream";
}

export function inferMimeTypeFromHint(hint: string): string | null {
  if (!hint) return null;
  // 检查是否已经是有效的 MIME 类型
  const normalizedHint = hint.trim().toLowerCase();
  if (normalizedHint.includes("/")) {
    return normalizedHint;
  }
  // 否则，尝试从扩展名推断
  return inferMimeTypeFromExtension(normalizedHint);
}
