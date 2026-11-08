// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  CanvasFileSnapshot,
  CanvasFileReceipt,
} from "@/shared/canvas/files";
export interface CanvasDraftSave {
  (
    file: CanvasFileSnapshot,
    content: string,
    operationId: string
  ): Promise<CanvasFileReceipt>;
}
/** One file and one accepted version. Pending commands survive transport retries. */
export class CanvasFileDraft {
  content: string;
  error = "";
  saving = false;
  private pending?: {
    file: CanvasFileSnapshot;
    content: string;
    operationId: string;
  };
  private running?: Promise<boolean>;
  constructor(
    public file: CanvasFileSnapshot,
    private writer: CanvasDraftSave
  ) {
    this.content = file.content ?? "";
  }
  get dirty() {
    return this.content !== (this.file.content ?? "") || !!this.pending;
  }
  observe(file: CanvasFileSnapshot) {
    if (file.canvasId !== this.file.canvasId || file.path !== this.file.path)
      return;
    if (file.revision === this.file.revision || this.saving) return;
    if (this.dirty) {
      this.error =
        "文件已在其他位置更新，当前草稿已保留。请对照差异后重新加载。";
      return;
    }
    this.file = file;
    this.content = file.content ?? "";
  }
  save(): Promise<boolean> {
    if (this.running) return this.running;
    const run = async () => {
      this.saving = true;
      this.error = "";
      try {
        while (this.dirty) {
          const command = (this.pending ??= {
            file: { ...this.file },
            content: this.content,
            operationId: crypto.randomUUID(),
          });
          const receipt = await this.writer(
            command.file,
            command.content,
            command.operationId
          );
          if (
            receipt.file.canvasId !== this.file.canvasId ||
            receipt.file.path !== this.file.path
          )
            throw new Error("保存回执的文件不匹配，请刷新后检查");
          this.file = { ...receipt.file, content: command.content };
          this.pending = undefined;
          // New input is saved against this exact receipt, never a remote refresh.
        }
        return true;
      } catch (error) {
        this.error =
          error instanceof Error ? error.message : "文件保存失败，请重试";
        return false;
      } finally {
        this.saving = false;
      }
    };
    this.running = run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
}
