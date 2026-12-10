// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile, access, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  settingsGroups,
  settingsPages,
} from "../../src/config/settings-navigation";
import { createUiManual, type ToolManualSource } from "./ui-manual";
import type { ManualOperation } from "../../src/shared/manual/types";

export async function compileUiManual() {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const output = join(root, ".tmp/ui-manual");
  const sources: ToolManualSource[] = [];
  const ids = new Set<string>();
  const routes = new Set<string>();
  const presentations = [
    ...new Bun.Glob("src/tools/**/*.presentation.ts").scanSync(root),
  ].sort();
  for (const presentation of presentations) {
    const source = presentation
      .replaceAll("\\", "/")
      .replace(/\.presentation\.ts$/, ".definition.ts");
    const module = await import(pathToFileURL(join(root, source)).href);
    const definition = module.default;
    if (ids.has(definition.id) || routes.has(definition.path))
      throw new Error(`工具定义重复：${source}`);
    ids.add(definition.id);
    routes.add(definition.path);
    const mapPath = join(
      root,
      source.replace(/\.definition\.ts$/, ".operation-map.ts")
    );
    const operationMap = (await Bun.file(mapPath).exists())
      ? (await import(pathToFileURL(mapPath).href)).default
      : undefined;
    sources.push({
      definition,
      source,
      settingsSchema: module.settingsSchema,
      operationMap,
    });
  }
  const { version } = await Bun.file(join(root, "package.json")).json();
  const { sourceCatalog: catalog, artifacts } = createUiManual(
    version,
    sources,
    settingsGroups,
    settingsPages
  );
  const documents = new Set<string>();
  const mapSources = new Set<string>();
  for (const entry of [...catalog.tools, ...catalog.settings]) {
    for (const document of entry.manual?.documents ?? [])
      documents.add(document);
    for (const destination of entry.manual?.destinations ?? []) {
      for (const document of destination.documents ?? [])
        documents.add(document);
      if (
        destination.location &&
        !routes.has(destination.location.path) &&
        destination.location.path !== "/settings"
      )
        throw new Error(`未知的功能跳转：${destination.location.path}`);
    }
  }
  for (const tool of catalog.tools) {
    const visit = (nodes: ManualOperation[]) => {
      for (const node of nodes) {
        for (const source of node.sources ?? []) mapSources.add(source);
        if (node.location && !routes.has(node.location.path))
          throw new Error(`未知的操作页面：${node.location.path}`);
        visit(node.children ?? []);
      }
    };
    visit(tool.manual?.operationMap?.operations ?? []);
    for (const setting of tool.settings)
      for (const document of setting.manual?.documents ?? [])
        documents.add(document);
  }
  for (const source of mapSources) {
    const path = resolve(root, source);
    if (
      !path.startsWith(resolve(root) + "/") &&
      !path.startsWith(resolve(root) + "\\")
    )
      throw new Error(`操作源码应位于仓库内：${source}`);
    await access(path);
  }
  for (const document of documents) {
    const path = resolve(root, "docs", document.split("#")[0]);
    if (
      !path.startsWith(resolve(root, "docs") + "/") &&
      !path.startsWith(resolve(root, "docs") + "\\")
    )
      throw new Error(`手册路径应位于 docs/：${document}`);
    await access(path);
  }
  // This directory is compiler-owned. Replace its snapshot after all sources validate.
  await rm(output, { recursive: true, force: true });
  for (const [path, content] of Object.entries(artifacts)) {
    const target = join(output, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  const bytes = Object.values(artifacts).reduce(
    (sum, text) => sum + Buffer.byteLength(text),
    0
  );
  console.log(
    `UI 手册：${catalog.tools.length} 个工具、${catalog.settings.length} 个设置页面、${catalog.tools.reduce((sum, tool) => sum + tool.settings.length, 0)} 个表单字段。`
  );
  console.log(
    `${Object.keys(artifacts).length} 个文件，${(bytes / 1024).toFixed(1)} KiB → ${output}`
  );
  for (const tool of catalog.tools.filter(
    (tool) => tool.manual?.operationMap
  )) {
    const data = JSON.parse(artifacts[`operations/${tool.id}.json`]);
    const pages = Object.entries(artifacts).filter(
      ([path]) => path.startsWith(`manual/${tool.id}/`) && path.endsWith(".md")
    );
    console.log(
      `${tool.name}：${data.stats.nodes} 个节点、${data.stats.actions} 项操作、${data.stats.workflows} 个任务，${pages.length} 篇阅读资料，最大 ${(Math.max(...pages.map(([, content]) => Buffer.byteLength(content))) / 1024).toFixed(1)} KiB`
    );
  }
  return { root, version, catalog, artifacts };
}

if (import.meta.main) await compileUiManual();
