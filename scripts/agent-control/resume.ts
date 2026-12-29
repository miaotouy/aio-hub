// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
// Run from a separate terminal or the surviving instance. No resident watcher.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { relayCommand } from "../../src/shared/runtime/relay";
import { discover, send } from "./cli";
import type { ControlCommand } from "../../src/services/agent-control/protocol";

async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
async function main() {
  const [pid, version, file, flag, installer, hash, ...extra] = process.argv
    .slice(2)
    .filter((a) => a !== "--");
  if (
    !/^\d+$/.test(pid) ||
    !version ||
    !file ||
    extra.length ||
    (flag !== undefined &&
      (flag !== "--install" ||
        !installer ||
        !hash ||
        !/^[a-f0-9]{64}$/i.test(hash)))
  )
    throw Error(
      "用法：bun run control:resume -- 旧PID 目标版本 wake.json [--install 安装包.exe SHA256]"
    );
  const [old] = await discover(undefined, pid);
  if (!old || !alive(old.pid)) throw Error("请在旧实例退出前启动接力");
  const wake: ControlCommand = JSON.parse(
    (await readFile(file, "utf8")).replace(/^\uFEFF/, "")
  );
  const command = relayCommand(wake);
  const target = await send(old, { op: "wake-target" });
  if (
    !target.ok ||
    !["sessionId", "anchor", "agentId", "revision"].every(
      (key) =>
        (target.result as Record<string, unknown>)[key] === wake.args![key]
    )
  )
    throw Error("请先在旧版核对接力会话和分支");
  if (
    installer &&
    (old.host !== "tauri" ||
      process.platform !== "win32" ||
      !path.isAbsolute(installer) ||
      !installer.toLowerCase().endsWith(".exe") ||
      (await digest(installer)) !== hash.toLowerCase())
  )
    throw Error("请核对 Windows Tauri 安装包绝对路径和摘要");
  console.log(
    JSON.stringify({
      waitingForExit: old.pid,
      version,
      operationId: command.operationId,
    })
  );
  const until = Date.now() + 180000;
  while (alive(old.pid)) {
    if (Date.now() > until) throw Error("旧进程仍在运行，已停止等待");
    await Bun.sleep(350);
  }
  if (installer) {
    if (
      (await discover()).some((i) => i.host === "tauri") ||
      (await digest(installer)) !== hash.toLowerCase()
    )
      throw Error("另有 Tauri 实例或安装包已变化，停止安装");
    await writeFile(file + ".install-started", hash, { flag: "wx" });
    const status = await Bun.spawn([installer, "/P", "/UPDATE", "/R"]).exited;
    if (status !== 0) throw Error("安装器失败，请检查现场");
  }
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await Bun.sleep(600);
    const candidates = (await discover()).filter(
      (m) =>
        m.pid !== old.pid && m.host === old.host && m.dataDir === old.dataDir
    );
    if (candidates.length > 1) throw Error("目标实例不唯一");
    const next = candidates[0];
    if (!next) continue;
    const state = await send(next, { op: "state" }).catch(() => null);
    if (!state?.ok) continue;
    const ready = state.result as { ready: boolean; version?: string };
    if (!ready.ready) continue;
    if (ready.version !== version)
      throw Error("实际启动版本与目标不符，未投递");
    const reply = await send(next, wake);
    console.log(JSON.stringify({ pid: next.pid, version, reply }));
    if (!reply.ok) process.exitCode = 1;
    return;
  }
  throw Error("等待同目录新版就绪超时，未投递");
}
main().catch((error) => {
  console.error(
    error instanceof SyntaxError ? "交接文件格式错误" : error.message
  );
  process.exitCode = 1;
});
