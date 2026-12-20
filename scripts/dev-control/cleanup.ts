// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  acquireInstanceLock,
  processAlive,
  readInstances,
  WORKSPACE_ROOT,
  type DevInstance,
} from "./discovery";
import { INSTANCE_ID_PATTERN, STARTUP_ID_PATTERN } from "./protocol";

const HOUR = 60 * 60 * 1000;

// A checkout may redirect a whole cache directory via a Windows junction.
async function directories(parent: string, pattern: RegExp) {
  try {
    if ((await fs.realpath(parent)) !== parent) return [];
    return (await fs.readdir(parent, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

// Updating a database or a nested profile does not touch the parent timestamp.
async function expired(file: string, cutoff: number): Promise<boolean> {
  const stat = await fs.lstat(file);
  if (Math.max(stat.mtimeMs, stat.birthtimeMs) >= cutoff) return false;
  if (!stat.isDirectory()) return stat.isFile();
  for (const name of await fs.readdir(file)) {
    if (!(await expired(path.join(file, name), cutoff))) return false;
  }
  return true;
}

export async function cleanupDevCaches(
  workspace: string,
  active: Pick<DevInstance, "instanceId" | "startupId">[],
  now = Date.now()
) {
  const root = await fs.realpath(workspace);
  const cutoff = now - 72 * HOUR;
  const control = path.join(root, ".dev-data/dev-control");
  const artifacts = path.join(control, "artifacts");
  const inUse = new Set(active.map((instance) => instance.startupId));

  async function removeOld(dir: string, instanceId?: string) {
    let release: (() => void) | undefined;
    try {
      if (
        (await fs.realpath(dir)) !== dir ||
        !(await fs.lstat(dir)).isDirectory() ||
        !(await expired(dir, cutoff))
      )
        return;
      // Only the Electron app directory is reused by a subsequent launch.
      if (instanceId) {
        release = await acquireInstanceLock(instanceId);
        if (!(await expired(dir, cutoff))) return;
      }
      await fs.rm(dir, { recursive: true });
      const parent = path.dirname(dir);
      if (parent !== artifacts) await fs.rmdir(parent).catch(() => {});
    } catch {
      // Busy or concurrently removed. Retry on the next sweep.
    } finally {
      release?.();
    }
  }

  const data = path.join(control, "data");
  for (const id of await directories(data, INSTANCE_ID_PATTERN)) {
    const parent = path.join(data, id);
    for (const startup of await directories(parent, STARTUP_ID_PATTERN)) {
      if (!inUse.has(startup)) await removeOld(path.join(parent, startup));
    }
  }
  for (const startup of await directories(artifacts, STARTUP_ID_PATTERN)) {
    if (!inUse.has(startup)) await removeOld(path.join(artifacts, startup));
  }
  const electron = path.join(root, ".dev-data/electron/instances");
  for (const id of await directories(electron, INSTANCE_ID_PATTERN)) {
    if (!active.some((instance) => instance.instanceId === id))
      await removeOld(path.join(electron, id, "app"), id);
  }

  for (const host of ["backend", "electron"]) {
    const parent = path.join(root, ".tmp", host + "-file-metadata");
    for (const pid of await directories(parent, /^[1-9]\d{0,9}$/)) {
      if (processAlive(Number(pid))) continue;
      const runtime = path.join(parent, pid, "native-runtime");
      const addon = path.join(runtime, "knowledge-addon.node");
      try {
        if (
          (await fs.realpath(addon)) !== addon ||
          !(await expired(addon, cutoff))
        )
          continue;
        await fs.unlink(addon);
        await fs.rmdir(runtime);
        await fs.rmdir(path.dirname(runtime));
      } catch {
        // Only remove empty parents; leave other test outputs alone.
      }
    }
  }
}

export function scheduleDevCleanup() {
  async function sweep() {
    try {
      const active = readInstances().filter(
        ({ launcherPid, appPid }) =>
          processAlive(launcherPid) || (appPid && processAlive(appPid))
      );
      await cleanupDevCaches(WORKSPACE_ROOT, active);
    } catch (error) {
      console.warn("[Dev] 清理过期开发缓存失败：", error);
    } finally {
      setTimeout(sweep, 12 * HOUR).unref();
    }
  }
  setTimeout(sweep, 5000).unref();
}
