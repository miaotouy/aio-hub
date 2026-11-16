// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";
interface Runtime {
  run(args: string): Promise<string>;
  cancel(): void;
  drainEvents(): string;
}
interface Addon {
  ColorPickerRuntime: new (kind: string) => Runtime;
  colorPickerCommand(command: string, args: string): Promise<string>;
}
export class ColorPicker {
  private addon?: Addon;
  private tasks = new Map<
    string,
    { owner: number; id: string; runtime: Runtime; detached: boolean }
  >();
  private closing = false;
  constructor(
    private root: string,
    private emit: (owner: number, event: string, payload: unknown) => unknown
  ) {}
  private native() {
    return (this.addon ??= createRequire(import.meta.url)(
      path.join(this.root, "native-runtime/knowledge-addon.node")
    ));
  }
  async run(
    owner: number,
    command: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    if (this.closing) throw new Error("应用正在退出");
    const kind =
      command === "color_picker_scan_images" ||
      command === "color_picker_cancel_scan"
        ? "scan"
        : "analyze";
    if (
      command === "color_picker_cancel_scan" ||
      command === "color_picker_cancel_analyze"
    ) {
      const id = kind === "scan" ? args.scanId : args.taskId;
      if (typeof id !== "string" || !id.trim())
        throw new Error("缺少图片任务 ID");
      this.tasks.get(owner + ":" + kind + ":" + id)?.runtime.cancel();
      return;
    }
    if (
      command !== "color_picker_scan_images" &&
      command !== "color_picker_analyze_images"
    )
      return JSON.parse(
        await this.native().colorPickerCommand(command, JSON.stringify(args))
      );
    const request = args.request as Record<string, unknown> | undefined;
    const id = kind === "scan" ? request?.scanId : request?.taskId;
    if (typeof id !== "string" || !id.trim())
      throw new Error("缺少图片任务 ID");
    const key = owner + ":" + kind + ":" + id;
    if (this.tasks.has(key)) throw new Error("图片任务已在运行");
    const task = {
      owner,
      id,
      runtime: new (this.native().ColorPickerRuntime)(kind),
      detached: false,
    };
    this.tasks.set(key, task);
    const drain = () => {
      const messages = JSON.parse(task.runtime.drainEvents()) as {
        event: string;
        payload: unknown;
      }[];
      if (!task.detached)
        for (const message of messages)
          this.emit(owner, message.event, message.payload);
    };
    const timer = setInterval(drain, 20);
    try {
      return JSON.parse(await task.runtime.run(JSON.stringify(request)));
    } finally {
      clearInterval(timer);
      drain();
      this.tasks.delete(key);
    }
  }
  disposeOwner(owner: number) {
    for (const task of this.tasks.values())
      if (task.owner === owner) {
        task.detached = true;
        task.runtime.cancel();
      }
  }
  shutdown() {
    this.closing = true;
    for (const task of this.tasks.values()) {
      task.detached = true;
      task.runtime.cancel();
    }
  }
}
