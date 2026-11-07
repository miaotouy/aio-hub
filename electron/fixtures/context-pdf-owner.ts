// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { pdfFixture } from "./pdf";
// Emit only the owned renderer's PID; the test kills this owner before rendering finishes.
const native = spawn;
// A separate pipe watches the worker's stdin lifetime when this Bun process is killed.
const data = pdfFixture(50, 4000, 4000);
const child = native(
  process.execPath,
  [
    process.argv[2] + "/pdf-runtime/worker.mjs",
    "1.5",
    "50",
    String(data.length),
  ],
  { stdio: ["pipe", "ignore", "ignore"], windowsHide: true }
);
child.stdin.on("error", () => {});
child.stdin.write(data);
process.stdout.write(JSON.stringify({ pid: child.pid }) + "\n");
child.once("close", () => {
  process.exitCode = 0;
});
