// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { watchBuildInputs } from "./watch-background-runtime";
import { buildBackgroundWorkers } from "./prepare-background-runtime";
import {
  compileElectronHost,
  publishElectronHost,
} from "./electron-host-build";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function watchElectronDev(
  output: string,
  initialInputs: string[],
  restartHost: () => Promise<void>
) {
  const requestPath = path.join(output, ".dev-restart");
  // Requests from an earlier launcher run have already expired.
  let appliedRequest = await Bun.file(requestPath)
    .text()
    .catch(() => "");
  return watchBuildInputs([...initialInputs, requestPath], {
    label: "Electron",
    sourceRoots: [
      "electron",
      "src/backend",
      "src/background-runtime",
      "src/llm-apis",
      "src/shared",
    ].map((directory) => path.join(root, directory)),
    async rebuild() {
      const request = await Bun.file(requestPath)
        .text()
        .catch(() => "");
      let forced: "backend" | "host" | undefined;
      if (request !== appliedRequest) {
        const input = JSON.parse(request);
        if (input.target !== "backend" && input.target !== "host")
          throw new Error("重启范围无效");
        forced = input.target;
      }
      // Host compilation precedes Worker publication: syntax errors leave both running versions intact.
      const host = await compileElectronHost();
      const backend = await buildBackgroundWorkers(
        path.join(output, "background-runtime")
      );
      const hostChanged = await publishElectronHost(output, host);
      if (hostChanged || forced === "host") {
        await restartHost();
        console.info("[Electron] 构建完成，正在重启主进程");
      } else if (backend.changed || forced === "backend") {
        await Bun.write(
          path.join(output, "background-runtime", ".dev-revision"),
          randomUUID()
        );
        console.info("[Electron] 构建完成，正在重启后端");
      }
      appliedRequest = request;
      return [...host.inputs, ...backend.inputs, requestPath];
    },
  });
}
