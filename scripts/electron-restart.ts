// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { INSTANCE_ID_PATTERN } from "./dev-control/protocol";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const instanceIndex = args.indexOf("--agent-instance");
const instance = instanceIndex < 0 ? undefined : args[instanceIndex + 1];
if (instanceIndex >= 0 && (!instance || !INSTANCE_ID_PATTERN.test(instance)))
  throw new Error("--agent-instance 需要有效实例名称");
const remaining = args.filter(
  (_, index) => index !== instanceIndex && index !== instanceIndex + 1
);
// With no instance option, every argument belongs to the target selection.
const targets = instanceIndex < 0 ? args : remaining;
if (
  targets.length > 1 ||
  targets.some((arg) => !["backend", "host"].includes(arg))
)
  throw new Error(
    "用法: bun run electron:restart -- [backend|host] [--agent-instance <名称>]"
  );
const target = targets[0] ?? "backend";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(
  root,
  ".dev-data/electron",
  instance ? `instances/${instance}/app` : "app"
);
try {
  const session = await Bun.file(path.join(output, ".dev-session.json")).json();
  if (!Number.isSafeInteger(session.pid) || session.pid <= 0) throw new Error();
  process.kill(session.pid, 0);
} catch {
  throw new Error(
    "未找到支持重启的开发启动器，请先运行 bun run electron:dev（已有旧实例需完整重启一次）"
  );
}
await Bun.write(
  path.join(output, ".dev-restart"),
  JSON.stringify({ target, id: randomUUID() })
);
console.info(
  `已提交${target === "host" ? "主进程" : "后端"}重启，请在 electron:dev 终端查看构建与重启结果。`
);
