// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { relativeApplicationPath } from "../../background-runtime/host/application-files";
import {
  FileSecurity,
  withinPath,
  type AgentFileSecurity,
} from "../../background-runtime/host/file-security";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { VcpConfig } from "../../shared/vcp/settings";
import { vcpToolMediaExtension } from "../../shared/vcp/tool-media";
import type {
  LocalMediaReference,
  VcpLocalMediaBinding,
} from "../../types/local-media";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import { targetPath } from "../file-operator/file-access";

type MediaLocation = { path: string; vcpLocal: VcpLocalMediaBinding };
type MediaPolicy = () => Promise<AgentFileSecurity>;
function localHosts() {
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const { address, family } of addresses ?? []) {
      if (family === "IPv6" && address.includes("%")) continue;
      const host = family === "IPv6" ? `[${address}]` : address;
      hosts.add(new URL(`http://${host}`).hostname);
    }
  }
  return hosts;
}

function localServer(config: VcpConfig, hosts: ReadonlySet<string>) {
  if (!config.useLocalToolMedia || !path.isAbsolute(config.vcpPath)) return;
  const url = new URL(config.wsUrl);
  if (!hosts.has(url.hostname) || url.username || url.password) return;
  if (url.protocol === "ws:") url.protocol = "http:";
  else if (url.protocol === "wss:") url.protocol = "https:";
  else return;
  url.pathname = url.pathname
    .replace(
      /\/(?:vcpinfo|VCPlog|vcp-distributed-server)(?:\/VCP_Key=.*)?\/?$/i,
      ""
    )
    .replace(/\/$/, "");
  url.search = "";
  url.hash = "";
  return url;
}

export async function localVcpConnection(config: VcpConfig) {
  try {
    const hosts = localHosts();
    const server = localServer(config, hosts);
    if (!server) return;
    const root = await fs.realpath(targetPath(config.vcpPath));
    if (root.startsWith("\\\\") || !(await fs.stat(root)).isDirectory()) return;
    return { root, server, config, hosts };
  } catch {
    return;
  }
}

type LocalConnection = NonNullable<
  Awaited<ReturnType<typeof localVcpConnection>>
>;

function outputPath(root: string, raw: string) {
  if (raw.split(/[\\/]/).includes("..")) throw Error("附件超出 VCP 媒体目录");
  const relative = (
    path.isAbsolute(raw) ? path.relative(root, raw) : raw
  ).replace(/\\/g, "/");
  const safe = relativeApplicationPath(relative);
  if (!/^(image|file)\//.test(safe)) throw Error("附件超出 VCP 媒体目录");
  return safe;
}

export function vcpOutputUrl(connection: LocalConnection, raw: string) {
  try {
    const url = new URL(raw);
    const { server, config, root, hosts } = connection;
    if (
      url.protocol !== server.protocol ||
      url.port !== server.port ||
      !hosts.has(url.hostname) ||
      url.username ||
      url.password
    )
      return;
    // Decode the raw route rather than URL.pathname, which normalizes dot segments.
    const route = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(raw)?.[1];
    const base = server.pathname.replace(/\/$/, "");
    if (!route?.startsWith(base + "/")) return;
    const match = /^\/(?:pw=([^/]*)\/)?(images|files)\/(.+)$/.exec(
      route.slice(base.length)
    );
    if (!match) return;
    const [, token, service, encoded] = match;
    const key = service === "images" ? config.vcpImageKey : config.vcpFileKey;
    if (token !== undefined && (!key || decodeURIComponent(token) !== key))
      return;
    if (token === undefined && url.hostname !== server.hostname) return;
    const parts = encoded.split("/").map(decodeURIComponent);
    if (parts.some((part) => /[/\\]/.test(part))) return;
    return outputPath(
      root,
      [service === "images" ? "image" : "file", ...parts].join("/")
    );
  } catch {
    return;
  }
}

export function vcpReadArgument(
  plugin: string,
  command: string,
  args: ToolArguments
) {
  try {
    if (
      plugin === "UrlFetch" &&
      typeof args.url === "string" &&
      args.url.startsWith("file://")
    ) {
      const url = new URL(args.url);
      if (url.hostname) return;
      return targetPath(fileURLToPath(url));
    }
    if (plugin === "ServerFileOperator" && command === "ReadFile") {
      const names = ["path", "filePath", "directoryPath", "searchPath"];
      const target =
        names.map((name) => args[name]).find((value) => value !== undefined) ??
        Object.entries(args).find(([name]) =>
          names.some((key) => key.toLowerCase() === name.toLowerCase())
        )?.[1];
      if (typeof target === "string" && path.isAbsolute(target))
        return targetPath(target);
    }
  } catch {
    return;
  }
}

async function inspect(
  connection: LocalConnection,
  filename: string,
  output: string | undefined,
  loadPolicy: MediaPolicy
) {
  const { root, server } = connection;
  const target = targetPath(
    output ? path.join(root, outputPath(root, output)) : filename
  );
  const resolved = await fs.realpath(target);
  if (resolved.startsWith("\\\\")) throw Error("附件需为本机文件");
  if (output) {
    const directory = path.join(root, output.split("/")[0]);
    if (!withinPath(resolved, directory)) throw Error("附件超出 VCP 媒体目录");
  }
  const policy = new FileSecurity(await loadPolicy());
  await policy.ensurePath(resolved);
  const stat = await fs.stat(resolved);
  const ext = path.extname(resolved).slice(1).toLowerCase();
  const mimeType = MIME_TYPE_MAP[ext];
  if (
    !stat.isFile() ||
    !mimeType ||
    ext === "svg" ||
    !vcpToolMediaExtension(mimeType)
  )
    throw Error("附件需为受支持的本机媒体文件");
  return {
    path: resolved,
    name: path.basename(resolved),
    type: mimeType.split("/")[0] as LocalMediaReference["type"],
    mimeType,
    size: stat.size,
    vcpLocal: { root, server: server.href, ...(output ? { output } : {}) },
  };
}

export async function inspectVcpToolMedia(
  connection: LocalConnection,
  filename: string,
  loadPolicy: MediaPolicy,
  isOutput: boolean
) {
  try {
    return await inspect(
      connection,
      filename,
      isOutput ? outputPath(connection.root, filename) : undefined,
      loadPolicy
    );
  } catch {
    return;
  }
}

/** Check the saved connection and current path policy again when opening a card or replaying a message. */
export async function resolveVcpToolMediaPath(
  location: MediaLocation,
  config: VcpConfig,
  loadPolicy: MediaPolicy
) {
  const { path: filename, vcpLocal: binding } = location;
  const connection = await localVcpConnection(config);
  if (
    !connection ||
    connection.root !== binding.root ||
    connection.server.href !== binding.server
  )
    throw Error("本机 VCP 连接或目录已变更");
  const media = await inspect(connection, filename, binding.output, loadPolicy);
  if (path.relative(filename, media.path)) throw Error("附件原路径已变更");
  return media.path;
}
