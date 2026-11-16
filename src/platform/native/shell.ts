// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import * as tauri from "@tauri-apps/plugin-shell";
import { getElectronBridge, request } from "../electron/client";
import { listen } from "../electron/events";
export * from "@tauri-apps/plugin-shell";

type Output = string | number[];
type Exit = { code: number | null; signal: number | null };
type Options = Parameters<typeof tauri.Command.create>[2];
class ElectronChild {
  constructor(readonly pid: number) {}
  write(data: string | number[]) {
    return request<void>("shell.write", { pid: this.pid, data });
  }
  kill() {
    return request<void>("shell.kill", { pid: this.pid });
  }
}
class ElectronCommand extends tauri.EventEmitter<{
  close: Exit;
  error: string;
}> {
  readonly stdout = new tauri.EventEmitter<{ data: Output }>();
  readonly stderr = new tauri.EventEmitter<{ data: Output }>();
  constructor(
    private program: string,
    private args: string | string[] = [],
    private options?: Options,
    private sidecar = false
  ) {
    super();
  }
  static create(program: string, args?: string | string[], options?: Options) {
    return new ElectronCommand(program, args, options);
  }
  static sidecar(program: string, args?: string | string[], options?: Options) {
    return new ElectronCommand(program, args, options, true);
  }
  execute() {
    return request("shell.execute", {
      program: this.program,
      args: this.args,
      options: this.options,
      sidecar: this.sidecar,
    });
  }
  async spawn() {
    const event = "shell:process:" + crypto.randomUUID();
    const stop = await listen<{ type: string; payload: unknown }>(
      event,
      ({ payload: message }) => {
        if (message.type === "stdout" || message.type === "stderr")
          this[message.type].emit("data", message.payload as Output);
        else if (message.type === "close") {
          stop();
          this.emit("close", message.payload as Exit);
        } else if (message.type === "error")
          this.emit("error", String(message.payload));
      }
    );
    try {
      const pid = await request<number>("shell.spawn", {
        program: this.program,
        args: this.args,
        options: this.options,
        sidecar: this.sidecar,
        event,
      });
      return new ElectronChild(pid);
    } catch (error) {
      stop();
      throw error;
    }
  }
}
export const Command: typeof tauri.Command = getElectronBridge()
  ? (ElectronCommand as unknown as typeof tauri.Command)
  : tauri.Command;
export const Child: typeof tauri.Child = getElectronBridge()
  ? ElectronChild
  : tauri.Child;
