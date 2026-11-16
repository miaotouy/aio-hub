// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceWindows } from "./workspace-windows";
interface Point {
  x: number;
  y: number;
}
interface Preview {
  isDestroyed(): boolean;
  setPosition(x: number, y: number): void;
  setAlwaysOnTop(value: boolean): void;
  showInactive(): void;
}
interface Host {
  workspace: WorkspaceWindows;
  windows: ReadonlyMap<string, Preview>;
  cursor(): Point;
  input(): { pressed: boolean; escape: boolean } | null;
  emit(owner: number, event: string, payload: unknown): void;
  error(error: unknown): void;
}
interface Session {
  owner: number;
  label: string;
  origin: Point;
  offset: Point;
  ready: Promise<string>;
  timer?: ReturnType<typeof setInterval>;
  finishing?: Promise<boolean>;
}
/** Cursor positions and window placement both use Electron's screen DIP coordinate space. */
export class DragSessions {
  private session?: Session;
  constructor(private readonly host: Host) {}
  async start(owner: number, value: unknown): Promise<void> {
    if (this.session) throw Error("已存在活动的拖拽会话");
    const config = value as Record<string, unknown>;
    if (
      !config ||
      ![
        config.mouseX,
        config.mouseY,
        config.handleOffsetX ?? 0,
        config.handleOffsetY ?? 0,
      ].every((v) => typeof v === "number" && Number.isFinite(v))
    )
      throw Error("拖拽位置无效");
    // Refuse to convert an already detached window back into a preview.
    const label = "detached-" + config.id;
    if (this.host.workspace.detached.has(label)) {
      await this.host.workspace.begin(owner, value);
      this.host.emit(owner, "drag-session-ended", { created: true });
      return;
    }
    const state: Session = {
      owner,
      label,
      origin: { x: Number(config.mouseX), y: Number(config.mouseY) },
      offset: {
        x: Number(config.handleOffsetX ?? 0),
        y: Number(config.handleOffsetY ?? 0),
      },
      ready: this.host.workspace.begin(owner, value),
    };
    this.session = state;
    try {
      await state.ready;
      if (this.session !== state || state.finishing) return;
      const preview = this.host.windows.get(state.label);
      if (!preview || preview.isDestroyed()) throw Error("分离预览已关闭");
      preview.setAlwaysOnTop(true);
      preview.showInactive();
      const tick = () => {
        if (this.session !== state || state.finishing) return;
        try {
          const win = this.host.windows.get(state.label);
          if (!win || win.isDestroyed()) {
            void this.end(owner, true).catch(this.host.error);
            return;
          }
          const current = this.host.cursor();
          win.setPosition(
            Math.round(current.x - state.offset.x),
            Math.round(current.y - state.offset.y)
          );
          this.host.workspace.updateStatus(
            owner,
            state.label,
            Math.hypot(
              current.x - state.origin.x,
              current.y - state.origin.y
            ) >= 50
          );
          const input = this.host.input();
          if (input?.escape || input?.pressed === false)
            void this.end(owner, input.escape).catch(this.host.error);
        } catch (error) {
          this.host.error(error);
          void this.end(owner, true).catch(this.host.error);
        }
      };
      state.timer = setInterval(tick, 16);
      state.timer.unref?.();
      tick();
    } catch (error) {
      if (this.session === state) this.session = undefined;
      await this.host.workspace
        .finalize(owner, state.label, false)
        .catch(() => {});
      throw error;
    }
  }
  end(owner: number, cancelled = false): Promise<boolean> {
    const state = this.session;
    if (!state) return Promise.resolve(false);
    if (state.owner !== owner)
      return Promise.reject(Error("拖拽会话属于其他窗口"));
    if (state.finishing) return state.finishing;
    clearInterval(state.timer);
    state.finishing = Promise.resolve()
      .then(async () => {
        await state.ready;
        if (this.session !== state) return false;
        const current = this.host.cursor();
        const created =
          !cancelled &&
          Math.hypot(current.x - state.origin.x, current.y - state.origin.y) >=
            50;
        const preview = this.host.windows.get(state.label);
        if (preview && !preview.isDestroyed()) {
          preview.setPosition(
            Math.round(current.x - state.offset.x),
            Math.round(current.y - state.offset.y)
          );
          preview.setAlwaysOnTop(false);
        }
        await this.host.workspace.finalize(owner, state.label, created);
        return created;
      })
      .finally(() => {
        if (this.session === state) {
          this.session = undefined;
          this.host.emit(owner, "drag-session-ended", {});
        }
      });
    return state.finishing;
  }
  disposeOwner(owner: number): void {
    const state = this.session;
    if (state?.owner !== owner) return;
    clearInterval(state.timer);
    this.session = undefined;
    this.host.workspace.disposeOwner(owner);
  }
  shutdown(): void {
    if (this.session) this.disposeOwner(this.session.owner);
  }
}
