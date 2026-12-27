// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  desktopApplication,
  fixedDrives,
} from "../../background-runtime/host/comfy-desktop";
import type {
  ComfyConnection,
  ComfyLocalInstance,
} from "../../shared/runtime/comfyui";
import { dataObject } from "../storage/json-document";
import { fail } from "./app";
import { localComfyReady } from "./desktop";

type Installation = Omit<ComfyLocalInstance, "online">;
const isFile = (path: string) =>
  stat(path).then(
    (s) => s.isFile(),
    () => false
  );
const hasComfy = async (path: string) =>
  (await isFile(join(path, "main.py"))) &&
  (await isFile(join(path, "comfy", "cli_args.py")));

function launchPort(args: unknown) {
  const value = Array.isArray(args)
    ? args.join(" ")
    : typeof args === "string"
      ? args
      : "";
  const port = Number(
    value.match(/(?:^|\s)--port(?:=|\s+)["']?(\d+)["']?(?=\s|$)/i)?.[1]
  );
  return port > 0 && port <= 65535 ? port : undefined;
}

async function metadata(file: string): Promise<unknown> {
  return readFile(file, "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => undefined);
}

async function desktopInstalls(signal: AbortSignal): Promise<Installation[]> {
  const app = await desktopApplication(signal);
  if (!app) return [];
  const support =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  const dir = join(support, "Comfy Desktop");
  const [entries, settings] = await Promise.all([
    metadata(join(dir, "installations.json")),
    metadata(join(dir, "settings.json")),
  ]);
  const installs: Installation[] = [];
  for (const item of Array.isArray(entries) ? entries : []) {
    if (
      !dataObject(item) ||
      item.remoteUrl ||
      item.status !== "installed" ||
      typeof item.installPath !== "string" ||
      !isAbsolute(item.installPath)
    )
      continue;
    const port = launchPort(item.launchArgs);
    installs.push({
      kind: "desktop",
      name:
        typeof item.name === "string" && item.name.trim()
          ? item.name
          : "ComfyUI",
      path: item.installPath,
      port: port ?? 8000,
      defaultPort: !port,
      desktopAutoLaunch:
        dataObject(settings) &&
        typeof item.id === "string" &&
        settings.autoLaunchOnStartup === item.id,
    });
  }
  return Array.isArray(entries)
    ? installs
    : [
        {
          kind: "desktop",
          name: "Comfy Desktop",
          path: app,
          port: 8000,
          defaultPort: true,
        },
      ];
}

async function commonFolders(signal: AbortSignal) {
  const home = homedir();
  const drives = await fixedDrives(signal);
  const roots = [
    home,
    join(home, "Desktop"),
    join(home, "Downloads"),
    join(home, "Documents"),
    ...drives.flatMap((drive) => [drive, join(drive, "AI"), join(drive, "SD")]),
  ];
  const folders = await Promise.all(
    roots.map(async (root) => {
      const entries = await readdir(root, { withFileTypes: true }).catch(
        () => []
      );
      return entries
        .filter((e) => e.isDirectory() && /comfy/i.test(e.name))
        .map((e) => join(root, e.name));
    })
  );
  return folders.flat();
}

// Read launch flags as text only. Multiple launchers can share the same endpoint.
async function launcherPorts(root: string) {
  const files = (await readdir(root).catch(() => [])).filter((name) =>
    /^run.*\.(bat|cmd)$/i.test(name)
  );
  const ports = new Set<number>();
  let usesDefault = false;
  for (const name of files) {
    const file = join(root, name);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > 65536) continue;
    const text = await readFile(file, "utf8").catch(() => "");
    for (const line of text.split(/\r?\n/)) {
      if (!/\bmain\.py\b/i.test(line) || /^\s*(?:@?rem\b|::)/i.test(line))
        continue;
      const port = launchPort(line);
      if (port) ports.add(port);
      else if (!line.includes("--port")) usesDefault = true;
    }
  }
  const choices = [...ports].map((port) => ({ port, defaultPort: false }));
  if (!ports.size || (usesDefault && !ports.has(8188)))
    choices.push({ port: 8188, defaultPort: true });
  return choices;
}

async function folderInstalls(folder: string): Promise<Installation[]> {
  const path = await realpath(folder).catch(() => undefined);
  if (!path) return [];
  const source = (await hasComfy(path)) ? path : join(path, "ComfyUI");
  if (source !== path && !(await hasComfy(source))) return [];
  const parent = dirname(source);
  const portable =
    (await isFile(join(parent, "python_embeded", "python.exe"))) ||
    (await isFile(join(parent, "python_embedded", "python.exe"))) ||
    (await isFile(join(parent, "run_nvidia_gpu.bat")));
  const root = portable ? parent : source;
  const ports = await launcherPorts(root);
  return ports.map((choice) => ({
    name: basename(root),
    kind: portable ? "portable" : "source",
    path: root,
    ...choice,
  }));
}

export async function scanLocal(
  directory: unknown,
  connections: ComfyConnection[],
  signal: AbortSignal
): Promise<ComfyLocalInstance[]> {
  if (
    directory !== undefined &&
    (typeof directory !== "string" || !isAbsolute(directory))
  )
    fail("请选择 ComfyUI 所在的文件夹");
  const [installs, folders]: [Installation[], string[]] = directory
    ? [[], [directory]]
    : await Promise.all([desktopInstalls(signal), commonFolders(signal)]);
  signal.throwIfAborted();
  for (const items of await Promise.all(folders.map(folderInstalls))) {
    for (const item of items)
      if (!installs.some((i) => i.path === item.path && i.port === item.port))
        installs.push(item);
  }
  const ports = new Set(installs.map((i) => i.port));
  if (!directory) {
    ports.add(8000);
    ports.add(8188);
    for (const c of connections)
      if (c.kind === "local" && c.port) ports.add(c.port);
  }
  const online = new Set<number>();
  const probe = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
  await Promise.all(
    [...ports].map(async (port) => {
      if (await localComfyReady(port, probe).catch(() => false))
        online.add(port);
    })
  );
  signal.throwIfAborted();
  for (const port of ports) {
    if (online.has(port) && !installs.some((i) => i.port === port))
      installs.push({ kind: "service", name: "ComfyUI", port });
  }
  return installs.map((i) => ({ ...i, online: online.has(i.port) }));
}
