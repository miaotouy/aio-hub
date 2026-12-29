import type { JsonValue } from "../types/json";

type JsonObject = Record<string, JsonValue>;

const AUDIO_FORMAT_ALIASES: Record<string, string> = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/x-m4a": "mp4",
  "audio/m4a": "mp4",
  "audio/x-flac": "flac",
  "audio/x-aiff": "aiff",
  "audio/x-caf": "caf",
  "audio/x-tta": "tta",
  "audio/x-ms-wma": "wma",
  "audio/x-ms-asf": "asf",
  "audio/x-matroska": "mka",
  "audio/matroska": "mka",
  "audio/vnd.avi": "avi",
  "audio/vnd.dts": "dts",
  "audio/x-flv": "flv",
  "audio/wavpack": "wv",
  "audio/basic": "au",
};

/**
 * `input_audio.format` must match the actual encoding; sending an ogg or flac
 * payload mislabeled as mp3 makes upstream providers reject or mis-decode it.
 * Unknown media types fall back to their lowercase subtype.
 */
export function audioInputFormat(mediaType: string | undefined): string {
  const normalized = mediaType?.split(";")[0]?.trim().toLowerCase();
  if (!normalized) return "mp3";
  const alias = AUDIO_FORMAT_ALIASES[normalized];
  if (alias) return alias;
  if (normalized === "audio/*" || !normalized.includes("/")) return "mp3";
  return normalized.split("/")[1] ?? "mp3";
}

const DOCUMENT_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/html": "html",
  "text/yaml": "yaml",
  "text/xml": "xml",
  "application/json": "json",
  "application/xml": "xml",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

export function readStringField(
  value: JsonObject | undefined,
  key: string
): string | undefined {
  const field = value?.[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

export function documentFilename(
  source: JsonObject | undefined,
  mediaType: string
): string {
  const explicit =
    readStringField(source, "filename") ??
    readStringField(source, "displayName") ??
    readStringField(source, "display_name");
  if (explicit) return explicit;

  const normalized = mediaType.split(";")[0]?.trim().toLowerCase();
  const extension =
    (normalized && DOCUMENT_EXTENSIONS[normalized]) ||
    normalized?.split("/")[1]?.replace(/[^a-z0-9-]/g, "") ||
    "bin";
  return `document.${extension}`;
}

/** Chat Completions takes raw bytes and a format, Responses takes a MIME data URL. */
export function readAudioInput(value: JsonValue, mediaType?: string) {
  const source =
    value && typeof value === "object" && !Array.isArray(value)
      ? value
      : undefined;
  let data =
    typeof value === "string" ? value : readStringField(source, "data");
  if (!data || /^https?:\/\//i.test(data))
    throw new Error("音频输入需要 Base64 数据，请检查原附件");
  if (data.startsWith("data:")) {
    const prefix = /^data:([^;,]+)(?:;[^,]*)?;base64,/i.exec(data);
    if (!prefix || data.length === prefix[0].length)
      throw new Error("音频数据地址缺少有效的 Base64 内容");
    mediaType = prefix[1];
    data = data.slice(prefix[0].length);
  }
  const mime = (
    mediaType ??
    readStringField(source, "contentType") ??
    readStringField(source, "mediaType") ??
    readStringField(source, "media_type") ??
    readStringField(source, "mimeType") ??
    readStringField(source, "mime_type")
  )
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const format = audioInputFormat(mime);
  const canonical =
    format === "mp3"
      ? "audio/mpeg"
      : ["wav", "flac", "aiff", "mp4"].includes(format)
        ? "audio/" + format
        : mime;
  return { data, format, mime: canonical };
}
