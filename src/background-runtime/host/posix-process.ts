// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from "node:crypto";

/** A liveness pipe lets the supervisor reap the command group even if Bun dies. */
const supervisor = String.raw`
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const launch = JSON.parse(Buffer.from(process.env.AIO_MANAGED_PROCESS, 'base64').toString('utf8'));
delete process.env.AIO_MANAGED_PROCESS;
let child, finished = false;
function reap() {
  if (!child || !child.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}
function finish(code) {
  if (finished) return;
  finished = true;
  reap();
  process.exit(code);
}
const lifetime = fs.createReadStream(null, { fd: 3, autoClose: false });
lifetime.on('end', () => finish(125));
lifetime.on('error', () => finish(125));
lifetime.resume();
process.on('SIGTERM', () => finish(143));
process.on('SIGINT', () => finish(130));
try {
  child = spawn(launch.executable, launch.args, { detached: true, stdio: 'inherit' });
  child.on('spawn', () => { if (launch.readyMarker) process.stderr.write(launch.readyMarker + '\n'); });
  child.on('error', error => {
    process.stderr.write(launch.failureMarker + error.message + '\n');
    finish(125);
  });
  child.on('exit', (code, signal) => finish(code === null ? 128 + (require('node:os').constants.signals[signal] || 1) : code));
} catch (error) {
  process.stderr.write(launch.failureMarker + error.message + '\n');
  finish(125);
}
`;

export function posixProcessCommand(
  executable: string,
  args: string[],
  readyMarker?: string
) {
  const failureMarker = "AIO_PROCESS_FAILURE_" + randomUUID() + ":";
  return {
    executable: process.execPath,
    args: ["-e", supervisor],
    env: {
      AIO_MANAGED_PROCESS: Buffer.from(
        JSON.stringify({ executable, args, failureMarker, readyMarker }),
        "utf8"
      ).toString("base64"),
    },
    failureMarker,
  };
}
