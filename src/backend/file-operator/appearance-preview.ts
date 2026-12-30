// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { builtinByUrl } from "../../utils/builtinWallpapers";
import { resolveCssResources } from "../../appearance/cssResources";
import { GENERATED_ASSET_MAX_BYTES } from "../../background-runtime/host/generated-assets";
import { isAssetReference } from "../../shared/agents/asset-refs";
import {
  activities,
  interactions,
  hasAppearanceProfiles,
  slots,
  snowImages,
  type Activity,
  type AppearanceBook,
  type Interaction,
} from "../../shared/chat/appearance";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { AppearanceSample } from "../../shared/runtime/visual-preview";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type { PreviewAgentImageReader } from "./preview-images";

function invalid(reason: string): never {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", reason);
}

export async function appearanceSample(
  source: string,
  args: ToolArguments,
  context: ToolCallContext,
  readImage?: PreviewAgentImageReader
) {
  const { activity = "idle", interactions: flags = [] } = args;
  if (typeof activity !== "string" || !Object.hasOwn(activities, activity))
    invalid("请检查 activity 活动名称");
  if (
    !Array.isArray(flags) ||
    flags.some(
      (key) => typeof key !== "string" || !Object.hasOwn(interactions, key)
    )
  )
    invalid("interactions 请填写交互状态名数组");
  let book: AppearanceBook;
  try {
    const json = JSON.parse(source);
    book = json?.chatAppearance ?? json;
  } catch {
    invalid("请提供 UTF-8 JSON 格式的 chatAppearance 草稿");
  }
  if (!book || !hasAppearanceProfiles(book))
    invalid("请检查 profiles 下各方案的 id、layers 和图层 slot");
  const profile = book.profiles.find((p) => p.id === book.activeId);
  if (!profile || book.disabled)
    invalid("请启用草稿并将 activeId 指向要试摆的方案");
  const refs = new Set<string>();
  const add = (ref: unknown) => {
    if (typeof ref === "string" && ref) refs.add(ref);
  };
  const warnings: string[] = [];
  for (const layer of profile.layers)
    if (!Object.hasOwn(slots, layer.slot))
      warnings.push("未知图层位置：" + layer.slot);
  for (const layer of [
    ...profile.layers,
    ...Object.values(
      profile.byPreset?.[profile.base ?? "follow"]?.layers ?? {}
    ),
  ]) {
    add(layer?.source);
    for (const patch of Object.values(layer?.variants ?? {}))
      add(patch?.source);
  }
  for (const map of Object.values(profile.avatars ?? {}))
    for (const ref of Object.values(map ?? {})) add(ref);
  const wallpaper = profile.wallpaper?.source;
  if (
    wallpaper &&
    !builtinByUrl.has(wallpaper) &&
    !["global", "snow", "solid"].includes(wallpaper)
  )
    add(wallpaper);
  for (const css of [profile.css, book.commonCss])
    if (typeof css === "string")
      resolveCssResources(css, (ref) => {
        add(ref);
        return ref;
      });

  const images: Record<string, string> = {};
  const unresolved: string[] = [];
  let size = Buffer.byteLength(source);
  for (const ref of refs) {
    context.signal.throwIfAborted();
    if (Object.values(snowImages).some((value) => value === ref)) continue;
    if (!readImage || !isAssetReference(ref)) {
      unresolved.push(ref);
      continue;
    }
    try {
      const image = await readImage(
        ref.replace(
          /^agent-asset:\/\/([^/]+\/[^/]+)$/,
          "agent-asset://self/$1"
        ),
        context
      );
      size += 4 * Math.ceil(image.bytes.length / 3);
      if (size > GENERATED_ASSET_MAX_BYTES)
        throw new ToolRuntimeError(
          "PREVIEW_TOO_LARGE",
          "请缩小试摆素材或减少图层"
        );
      images[ref] =
        `data:${image.mimeType};base64,${image.bytes.toString("base64")}`;
    } catch (error) {
      context.signal.throwIfAborted();
      if (
        !(error instanceof ToolRuntimeError) ||
        !["AGENT_IMAGE_ACCESS_DENIED", "AGENT_IMAGE_UNAVAILABLE"].includes(
          error.code
        )
      )
        throw error;
      unresolved.push(ref);
    }
  }
  const sample: AppearanceSample = {
    book,
    images,
    activity: activity as Activity,
    interactions: flags as Interaction[],
  };
  return { sample, unresolved, warnings };
}
