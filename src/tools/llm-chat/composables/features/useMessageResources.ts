// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onScopeDispose, shallowRef, watch } from "vue";
import type { ChatSessionDetail } from "@/shared/chat/session";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useImageViewer } from "@/composables/useImageViewer";
import { writePreviewImage } from "@/platform/native/clipboard";
import { copyFile } from "@/platform/native/fs";
import { showSaveDialog } from "@/platform/modules/dialog";
import { toLocalAssetUrl } from "@/platform/modules/assets";
import { customMessage } from "@/utils/customMessage";
import { showFileSaved } from "@/utils/fileSavedMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  attachmentId,
  isHostAsset,
  type MessageResources,
} from "@/tools/rich-text-renderer/utils/messageResources";

const errors = createModuleErrorHandler("ChatMessageResources");
type MessageOwner = {
  message: ChatMessageNode | ChatMessageNode[];
  sessionDetail: ChatSessionDetail | null;
};
export interface MessageFile {
  assetId?: string;
  path: string;
  name: string;
  size: number;
  resolve: () => Promise<MessageFile>;
}

/** Only ancestors of this reply can supply a reference, even when another branch is active. */
function findMessageAsset(
  { message, sessionDetail }: MessageOwner,
  id: string
) {
  const visited = new Set<string>();
  // An export can include several branches. Only the picked rows and their
  // ancestors can supply attachments, just as in the original replies.
  for (const origin of Array.isArray(message) ? message : [message]) {
    let node: ChatMessageNode | undefined = origin;
    while (node && !visited.has(node.id)) {
      visited.add(node.id);
      const attachment =
        node.attachments?.find((item) => item.id === id) ??
        node.metadata?.previewAssets?.find((item) => item.id === id);
      if (attachment) return attachment.path;
      const media = node.localMedia?.find(
        (item) => item.id === id && item.assetPath
      );
      if (media) return media.assetPath;
      node = node.parentId ? sessionDetail?.nodes[node.parentId] : undefined;
    }
  }
}

export function workspaceDestination(source: string) {
  if (/^workspace:/i.test(source)) {
    const relative = decodeURIComponent(source.slice(10));
    if (
      !relative ||
      /^[\\/]|:/.test(relative) ||
      relative.split(/[\\/]/).includes("..")
    )
      throw Error("请使用工作区相对路径");
    return relative;
  }
  const url = new URL(source, "https://localhost");
  if (isHostAsset(source)) {
    // Tauri encodes the entire absolute path. Electron adds a window-local query.
    return decodeURIComponent(url.pathname.replace(/^\//, ""));
  }
  if (url.protocol !== "file:" || url.host) throw Error("请使用本机文件");
  return decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i, "");
}

async function resolveMessageFile(
  owner: MessageOwner,
  source: string
): Promise<MessageFile> {
  const id = attachmentId(source);
  const resolve = () => resolveMessageFile(owner, source);
  if (id || /^appdata:\/\//i.test(source)) {
    const relative = id
      ? findMessageAsset(owner, id)
      : decodeURIComponent(source.slice(10));
    if (
      !relative ||
      /[:\\\0]/.test(relative) ||
      relative.split("/").some((p) => !p || p === ".." || p === ".")
    )
      throw Error("附件已失效");
    // Legacy inline images have a catalog path, but may have no attachment on this node.
    const assetId =
      id ??
      relative
        .split("/")
        .pop()!
        .replace(/\.[^.]+$/, "");
    const asset = await assetManagerEngine.getAssetById(assetId);
    if (!asset || asset.path !== relative) throw Error("附件已移除");
    const base = await assetManagerEngine.getAssetBasePath();
    return {
      assetId: asset.id,
      path: `${base.replace(/[\\/]+$/, "")}/${relative}`,
      name: asset.name.split(/[\\/]/).pop()!,
      size: asset.size,
      resolve,
    };
  }
  const sessionId = owner.sessionDetail?.id;
  if (!sessionId) throw Error("缺少来源会话");
  const file = await backendSessionsClient.workspaceFile(
    sessionId,
    workspaceDestination(source)
  );
  return { ...file, name: file.path.split(/[\\/]/).pop()!, resolve };
}

export async function saveMessageFile(file: MessageFile) {
  try {
    const target = await showSaveDialog({
      title: "另存为",
      defaultPath: file.name,
    });
    if (!target) return;
    const { path } = await file.resolve();
    if (path.replace(/\\/g, "/") === target.replace(/\\/g, "/")) return;
    await copyFile(path, target);
    showFileSaved(target);
  } catch (error) {
    errors.error(error, "保存失败，请检查原文件和保存位置");
  }
}

export function useMessageResources(props: MessageOwner) {
  const preview = shallowRef<MessageFile>();
  const collectingId = shallowRef("");
  const viewer = useImageViewer();
  let request = 0;
  onScopeDispose(() => {
    request++;
  });
  watch(
    () => [
      Array.isArray(props.message) ? props.message : props.message.id,
      props.sessionDetail?.id,
    ],
    () => {
      request++;
      preview.value = undefined;
      collectingId.value = "";
    }
  );
  const resolve = (source: string) =>
    resolveMessageFile(
      { message: props.message, sessionDetail: props.sessionDetail },
      source
    );
  const resources: MessageResources = {
    async mediaUrl(source) {
      const file = await resolve(source);
      return toLocalAssetUrl(file.path);
    },
    async open(source) {
      const current = ++request;
      try {
        const file = await resolve(source);
        if (current !== request) return;
        if (/\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(file.path)) {
          const { assetId } = file;
          viewer.show(toLocalAssetUrl(file.path), 0, {
            title: () => file.name,
            className: "chat-resource-viewer",
            toolbar: {
              copyImage: async () => {
                try {
                  await writePreviewImage((await file.resolve()).path);
                  customMessage.success("图片已复制");
                } catch (error) {
                  errors.error(error, "复制图片失败，请尝试另存为");
                }
              },
              saveImage: () => saveMessageFile(file),
              ...(assetId && {
                collectImage: () => {
                  viewer.hide();
                  collectingId.value = assetId;
                },
              }),
            },
            ready() {
              const root = document.querySelector(
                ".chat-resource-viewer .viewer-toolbar"
              );
              for (const [action, label] of [
                ["copy", "复制"],
                ["save", "另存为"],
                ["collect", "收进角色库"],
              ]) {
                const button = root?.querySelector(`.viewer-${action}-image`);
                if (button) button.textContent = label;
              }
            },
          });
        } else preview.value = file;
      } catch (error) {
        if (current === request)
          errors.error(
            error,
            attachmentId(source) || /^appdata:/i.test(source)
              ? "附件已失效，请重新发送"
              : "无法打开文件，请在当前会话工作区检查文件位置和访问权限"
          );
      }
    },
  };
  return { resources, preview, collectingId };
}
