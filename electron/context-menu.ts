// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  clipboard,
  Menu,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";

/** Chromium forwards right-clicks that the page hasn't handled with preventDefault(). */
export function installContextMenu(
  win: BrowserWindow,
  resolveAssetPath: (url: string) => string | undefined
) {
  const contents = win.webContents;
  contents.on("context-menu", (event, params) => {
    if (event.defaultPrevented) return;
    const { editFlags, srcURL, linkURL, x, y } = params;
    const items: MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      items.push(
        { role: "undo", label: "撤销", enabled: editFlags.canUndo },
        { role: "redo", label: "重做", enabled: editFlags.canRedo },
        { type: "separator" },
        { role: "cut", label: "剪切", enabled: editFlags.canCut },
        { role: "copy", label: "复制", enabled: editFlags.canCopy },
        { role: "paste", label: "粘贴", enabled: editFlags.canPaste },
        { role: "delete", label: "删除", enabled: editFlags.canDelete },
        { type: "separator" },
        { role: "selectAll", label: "全选", enabled: editFlags.canSelectAll }
      );
    } else if (params.selectionText && editFlags.canCopy) {
      items.push({ role: "copy", label: "复制" });
    }

    if (params.mediaType === "image" && params.hasImageContents) {
      const file = resolveAssetPath(srcURL);
      if (items.length) items.push({ type: "separator" });
      items.push({
        label: "复制图片",
        click: () => contents.copyImageAt(x, y),
      });
      if (
        file ||
        /^(https?:|blob:|data:image\/|aiohub:\/\/app\/)/i.test(srcURL)
      ) {
        items.push({
          label: "图片另存为…",
          click: () => contents.downloadURL(srcURL),
        });
      }
      if (file) {
        items.push({
          label: "打开所在目录",
          click: () => shell.showItemInFolder(file),
        });
      } else if (/^https?:/i.test(srcURL)) {
        items.push({
          label: "复制图片地址",
          click: () => clipboard.writeText(srcURL),
        });
      }
    }
    if (/^(https?|mailto):/i.test(linkURL)) {
      if (items.length) items.push({ type: "separator" });
      items.push({
        label: "复制链接地址",
        click: () => clipboard.writeText(linkURL),
      });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}
