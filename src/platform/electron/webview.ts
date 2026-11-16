// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WebviewOptions } from "../native/webview";
import { PhysicalPosition, PhysicalSize, Position, Size } from "../native/dpi";
import type { LogicalPosition, LogicalSize } from "../native/dpi";
import { ElectronWindow, getCurrentWindow } from "./window";
import { getElectronBridge, request } from "./client";
import { emit, emitTo, listen, once } from "./events";
import { onDragDropEvent } from "./drag-drop";
import type { EventCallback, UnlistenFn } from "../native/events";
interface Descriptor {
  label: string;
  windowLabel: string;
}
export class ElectronWebview {
  private created: Promise<unknown>;
  readonly label: string;
  window: ElectronWindow;
  constructor(
    window: { label: string },
    label: string,
    options?: WebviewOptions,
    existing = false
  ) {
    this.label = label;
    this.window = new ElectronWindow(window.label, undefined, true);
    this.created = existing
      ? Promise.resolve()
      : request("webview.create", {
          windowLabel: window.label,
          label,
          options,
        });
    void this.created.catch(() => {});
  }
  static getCurrent() {
    const host = getElectronBridge()!;
    return new ElectronWebview(
      getCurrentWindow(),
      host.metadata.webviewLabel ?? host.metadata.label,
      undefined,
      true
    );
  }
  static async getAll() {
    return (await request<Descriptor[]>("webview.all")).map(
      (entry) =>
        new ElectronWebview(
          { label: entry.windowLabel },
          entry.label,
          undefined,
          true
        )
    );
  }
  static async getByLabel(label: string) {
    return (await this.getAll()).find((view) => view.label === label) ?? null;
  }
  private async call<T = void>(method: string, value?: unknown) {
    await this.created;
    return request<T>("webview.call", { label: this.label, method, value });
  }
  async position() {
    return new PhysicalPosition(
      await this.call<{ x: number; y: number }>("position")
    );
  }
  async size() {
    return new PhysicalSize(
      await this.call<{ width: number; height: number }>("size")
    );
  }
  close() {
    return this.call("close");
  }
  setSize(value: LogicalSize | PhysicalSize | Size) {
    return this.call("setSize", value instanceof Size ? value.size : value);
  }
  setPosition(value: LogicalPosition | PhysicalPosition | Position) {
    return this.call(
      "setPosition",
      value instanceof Position ? value.position : value
    );
  }
  setFocus() {
    return this.call("setFocus");
  }
  setAutoResize(value: boolean) {
    return this.call("setAutoResize", value);
  }
  hide() {
    return this.call("hide");
  }
  show() {
    return this.call("show");
  }
  setZoom(value: number) {
    return this.call("setZoom", value);
  }
  async reparent(window: { label: string } | string) {
    const label = typeof window === "string" ? window : window.label;
    await this.call("reparent", label);
    this.window = new ElectronWindow(label, undefined, true);
  }
  clearAllBrowsingData() {
    return this.call("clearAllBrowsingData");
  }
  setBackgroundColor(value: unknown) {
    return this.call("setBackgroundColor", value);
  }
  listen<T>(event: string, handler: EventCallback<T>) {
    if (event === "tauri://created" || event === "tauri://error")
      return this.once(event, handler);
    return listen(event, handler, {
      target: { kind: "Webview", label: this.label },
    });
  }
  async once<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
    if (event === "tauri://created" || event === "tauri://error") {
      let active = true;
      void this.created.then(
        () => {
          if (active && event === "tauri://created")
            handler({ event, id: 0, payload: undefined as T });
        },
        (error) => {
          if (active && event === "tauri://error")
            handler({ event, id: 0, payload: String(error) as T });
        }
      );
      return () => {
        active = false;
      };
    }
    return once(event, handler, {
      target: { kind: "Webview", label: this.label },
    });
  }
  emit(event: string, payload?: unknown) {
    return emit(event, payload);
  }
  emitTo(
    target: string | { kind: string; label?: string },
    event: string,
    payload?: unknown
  ) {
    return emitTo(target, event, payload);
  }
  onDragDropEvent(handler: Parameters<typeof onDragDropEvent>[1]) {
    return onDragDropEvent(this.label, handler);
  }
}
