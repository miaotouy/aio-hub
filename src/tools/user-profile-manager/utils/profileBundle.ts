// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { fileTypeFromBuffer } from "file-type";
import { assetGroupIdIssue } from "@/shared/agents/assetGroupId";
import type { ProfileAvatarCrop } from "@/shared/user-profiles/types";
export const bundleLimit = 64 * 1024 ** 2;
export const bundleFormat = "aiohub.user-profile.v1";
export class BundleError extends Error {}
function check(ok: unknown): asserts ok {
  if (!ok) throw new BundleError("档案包格式或图片引用无效");
}
function text(value: unknown, max = 256) {
  check(typeof value === "string" && value.length <= max);
  return value;
}
function imageHandle(value: unknown) {
  const s = text(value).trim();
  check(
    s &&
      !/[\x00-\x1f]/.test(s) &&
      !s.split(/[\\/]/).some((part) => part === "." || part === "..")
  );
  return s;
}
function list(value: unknown) {
  check(Array.isArray(value) && value.length <= 256);
  return value;
}
export function encodeImage(bytes: Uint8Array) {
  let data = "";
  for (let i = 0; i < bytes.length; i += 24576)
    data += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  return data;
}
async function unpack(data: unknown) {
  check(typeof data === "string" && data.length > 0);
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const type = await fileTypeFromBuffer(bytes);
  check(
    type && ["png", "jpg", "gif", "webp", "avif", "bmp"].includes(type.ext)
  );
  return { bytes, extension: type.ext };
}
function cropOf(c: ProfileAvatarCrop) {
  check(
    c &&
      [c.x, c.y, c.width, c.height].every(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000
      ) &&
      c.width &&
      c.height
  );
  return { x: c.x, y: c.y, width: c.width, height: c.height };
}
export async function parseBundle(bytes: Uint8Array) {
  check(bytes.length <= bundleLimit);
  const input = JSON.parse(new TextDecoder().decode(bytes));
  check(input?.format === bundleFormat);
  const profile = {
    name: text(input.name).trim(),
    displayName: text(input.displayName ?? ""),
    content: text(input.content, 2000000),
  };
  check(profile.name);
  const keys = new Set(["default"]);
  const groups = list(input.groups).map((g) => {
    const id = text(g.id).trim();
    check(!assetGroupIdIssue(id) && !keys.has(id));
    keys.add(id);
    return {
      id,
      name: text(g.name),
      description: text(g.description ?? "", 10000),
    };
  });
  const names = new Set<string>();
  const images: Array<{
    name: string;
    group: string;
    description: string;
    bytes: Uint8Array;
    extension: string;
  }> = [];
  for (const i of list(input.images)) {
    const n = imageHandle(i.name);
    check(keys.has(i.group));
    const key = JSON.stringify([i.group, n]);
    check(!names.has(key));
    names.add(key);
    images.push({
      name: n,
      group: text(i.group),
      description: text(i.description ?? "", 10000),
      ...(await unpack(i.data)),
    });
  }
  function image(index: unknown, group?: string) {
    check(
      typeof index === "number" &&
        Number.isInteger(index) &&
        images[index] &&
        (!group || images[index].group === group)
    );
    return index;
  }
  const packs = list(input.packs).map((p) => {
    check(keys.has(p.group));
    keys.delete(p.group);
    return {
      name: text(p.name),
      group: text(p.group),
      cover: p.cover === undefined ? undefined : image(p.cover, p.group),
    };
  });
  const avatar =
    input.avatar === undefined
      ? undefined
      : {
          ...(await unpack(input.avatar.data)),
          source:
            input.avatar.source === undefined
              ? undefined
              : {
                  index: image(input.avatar.source.index),
                  crop: cropOf(input.avatar.source.crop),
                },
        };
  const icon = text(input.icon ?? "");
  check(!icon || /^\/model-icons\/[\w-]+\.(?:svg|png)$/.test(icon));
  return {
    profile,
    groups,
    images,
    packs,
    avatar,
    icon,
    portrait: input.portrait === undefined ? undefined : image(input.portrait),
  };
}
