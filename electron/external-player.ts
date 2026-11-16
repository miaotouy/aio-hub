// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";

export const externalPlayerCommands = [
  "find_player_windows",
  "get_player_window_rect",
  "is_window_valid",
  "get_external_player_status",
  "get_mpc_be_status",
  "create_danmaku_overlay_window",
  "close_danmaku_overlay_window",
  "set_danmaku_overlay_zorder",
  "bring_danmaku_overlay_to_top",
  "set_danmaku_overlay_ignore_cursor",
] as const;
const label = "danmaku-overlay";
interface PlayerRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  isFullscreen: boolean;
}
interface OverlayWindow {
  isDestroyed(): boolean;
  getNativeWindowHandle(): Buffer;
  setIgnoreMouseEvents(ignore: boolean): void;
  setHasShadow(shadow: boolean): void;
  setPosition(x: number, y: number): void;
  setSize(width: number, height: number): void;
  showInactive(): void;
  destroy(): void;
}
interface Host {
  root: string;
  windows: ReadonlyMap<string, OverlayWindow>;
  create(label: string, options: Record<string, unknown>): Promise<void>;
  toDip(rect: PlayerRect): {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  platform?: NodeJS.Platform;
  native?(command: string, args: Record<string, unknown>): Promise<unknown>;
}
export function nativeWindowHandle(
  window: Pick<OverlayWindow, "getNativeWindowHandle">
): number {
  const bytes = window.getNativeWindowHandle();
  const value =
    bytes.length >= 8 ? Number(bytes.readBigUInt64LE()) : bytes.readUInt32LE();
  if (!Number.isSafeInteger(value) || value <= 0) throw Error("窗口句柄无效");
  return value;
}
/** The owning document releases the single transparent overlay on navigation or close. */
export class ExternalPlayer {
  private owner?: number;
  private generation = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private addon?: {
    externalPlayer(command: string, configuration: string): Promise<string>;
  };
  constructor(private readonly host: Host) {}
  private native(
    command: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    if (this.host.native) return this.host.native(command, args);
    this.addon ??= createRequire(import.meta.url)(
      path.join(this.host.root, "native-runtime/knowledge-addon.node")
    );
    return this.addon!.externalPlayer(command, JSON.stringify(args)).then(
      (value) => JSON.parse(value)
    );
  }
  private overlay(): OverlayWindow | undefined {
    const win = this.host.windows.get(label);
    return win && !win.isDestroyed() ? win : undefined;
  }
  async setDecorations(
    window: OverlayWindow,
    decorations: boolean
  ): Promise<void> {
    if ((this.host.platform ?? process.platform) !== "win32")
      throw Error("当前系统的窗口边框需要在创建窗口时设置");
    await this.native("set_window_decorations", {
      hwnd: nativeWindowHandle(window),
      decorations,
    });
  }
  async run(
    owner: number,
    command: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    if ((this.host.platform ?? process.platform) !== "win32")
      throw Error("外部播放器弹幕覆盖需要 Windows 桌面版");
    if (command === "create_danmaku_overlay_window") {
      const version = ++this.generation;
      this.owner = owner;
      const operation = this.tail.then(async () => {
        const rect = (await this.native("get_player_window_rect", {
          hwnd: args.targetHwnd,
        })) as PlayerRect;
        if (version !== this.generation) throw Error("弹幕覆盖操作已取消");
        let win = this.overlay();
        if (!win) {
          await this.host.create(label, {
            url: "danmaku-overlay.html",
            title: "Danmaku Overlay",
            transparent: true,
            skipTaskbar: true,
            visible: false,
            focus: false,
            minWidth: 1,
            minHeight: 1,
            width: Math.max(1, rect.width / rect.scaleFactor),
            height: Math.max(1, rect.height / rect.scaleFactor),
            resizable: false,
          });
          win = this.overlay();
        }
        if (version !== this.generation) {
          win?.destroy();
          throw Error("弹幕覆盖操作已取消");
        }
        if (!win) throw Error("弹幕覆盖窗口创建失败，请重试");
        try {
          const bounds = this.host.toDip(rect);
          win.setIgnoreMouseEvents(true);
          win.setHasShadow(false);
          win.setPosition(Math.round(bounds.x), Math.round(bounds.y));
          win.setSize(
            Math.max(1, Math.round(bounds.width)),
            Math.max(1, Math.round(bounds.height))
          );
          win.showInactive();
          await this.native("set_overlay_zorder", {
            overlayHwnd: nativeWindowHandle(win),
            targetHwnd: args.targetHwnd,
            topmost: rect.isFullscreen,
          });
          if (version !== this.generation) throw Error("弹幕覆盖操作已取消");
          return label;
        } catch (error) {
          if (!win.isDestroyed()) win.destroy();
          throw error;
        }
      });
      this.tail = operation.catch(() => {});
      return operation;
    }
    if (command === "close_danmaku_overlay_window") {
      this.disposeOwner(owner);
      return;
    }
    if (
      [
        "set_danmaku_overlay_zorder",
        "bring_danmaku_overlay_to_top",
        "set_danmaku_overlay_ignore_cursor",
      ].includes(command)
    ) {
      const win = this.overlay();
      if (!win) return;
      if (this.owner !== owner) throw Error("弹幕覆盖窗口正在由其他页面使用");
      if (command === "set_danmaku_overlay_ignore_cursor") {
        if (typeof args.ignore !== "boolean") throw Error("鼠标穿透设置无效");
        win.setIgnoreMouseEvents(args.ignore);
        return;
      }
      return this.native("set_overlay_zorder", {
        overlayHwnd: nativeWindowHandle(win),
        targetHwnd: args.targetHwnd ?? 0,
        topmost:
          command === "bring_danmaku_overlay_to_top" || args.topmost === true,
      });
    }
    return this.native(command, args);
  }
  disposeOwner(owner: number): void {
    if (this.owner !== owner) return;
    this.owner = undefined;
    ++this.generation;
    this.overlay()?.destroy();
  }
  shutdown(): void {
    if (this.owner !== undefined) this.disposeOwner(this.owner);
  }
}
