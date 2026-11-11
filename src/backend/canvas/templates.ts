// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  containedApplicationPath,
  applicationPath,
} from "../../background-runtime/host/application-files";
import { normalizeCanvasRelativePath } from "../../shared/canvas/paths";
import type { CanvasTemplateOption } from "../../shared/canvas/projects";
import {
  canvasHash,
  canvasFailure,
  canvasTree,
  readCanvasBytes,
  parseCanvasJson,
  present,
  record,
} from "./project-files";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/canvas/templates");
const categories = [
  "basic",
  "animation",
  "data-viz",
  "game",
  "portfolio",
  "tool",
  "custom",
];
/** Resource locations are host-selected. Neither the UI nor an Agent can supply a filesystem root. */
export class CanvasTemplates {
  constructor(
    private root: string,
    private builtinRoot?: string
  ) {}
  private async roots() {
    return {
      builtin: this.builtinRoot,
      user: applicationPath(this.root, "canvases/templates/user"),
    };
  }
  async read(key: string) {
    const match = /^(builtin|user):([A-Za-z0-9][A-Za-z0-9_-]{0,99})$/.exec(key);
    if (!match) canvasFailure("CANVAS_TEMPLATE_INVALID", "请选择有效模板");
    const source = match[1] as "builtin" | "user",
      id = match[2];
    const root = (await this.roots())[source];
    if (!root)
      canvasFailure(
        "CANVAS_TEMPLATE_MISSING",
        "内置模板资源尚未就绪，请重新启动应用"
      );
    const bundle = await containedApplicationPath(root, id);
    const manifest = await readCanvasBytes(
      await containedApplicationPath(bundle, "template.json")
    );
    if (!manifest.bytes)
      canvasFailure("CANVAS_TEMPLATE_MISSING", "模板已移除，请刷新模板列表");
    const value = parseCanvasJson(manifest.bytes);
    if (
      !record(value) ||
      value.id !== id ||
      typeof value.name !== "string" ||
      !value.name.trim() ||
      typeof value.description !== "string" ||
      typeof value.version !== "string" ||
      !categories.includes(String(value.category)) ||
      typeof value.entryFile !== "string" ||
      (value.tags !== undefined &&
        (!Array.isArray(value.tags) ||
          value.tags.some((tag) => typeof tag !== "string")))
    )
      canvasFailure(
        "CANVAS_TEMPLATE_INVALID",
        "模板清单损坏，请检查 template.json"
      );
    const entryFile = normalizeCanvasRelativePath(value.entryFile);
    const filesRoot = await containedApplicationPath(bundle, "files"),
      tree = await canvasTree(filesRoot);
    for (const relative of tree.files) normalizeCanvasRelativePath(relative);
    if (!tree.files.includes(entryFile))
      canvasFailure(
        "CANVAS_TEMPLATE_INVALID",
        "模板入口文件缺失，请检查模板内容"
      );
    const option: CanvasTemplateOption = {
      id,
      key,
      source,
      name: value.name,
      description: value.description,
      version: value.version,
      category: value.category as CanvasTemplateOption["category"],
      entryFile,
      ...(Array.isArray(value.tags) ? { tags: value.tags as string[] } : {}),
      ...(typeof value.author === "string" ? { author: value.author } : {}),
      ...(typeof value.icon === "string" ? { icon: value.icon } : {}),
      revision: canvasHash(manifest.revision + tree.revision),
    };
    return { option, filesRoot, files: tree.files };
  }
  async list(): Promise<{
    templates: CanvasTemplateOption[];
    issues: string[];
  }> {
    const templates: CanvasTemplateOption[] = [],
      issues: string[] = [];
    for (const [source, root] of Object.entries(await this.roots())) {
      if (!root || !(await present(root))) {
        if (source === "builtin")
          issues.push("内置模板资源缺失，请重新安装或重新启动应用");
        continue;
      }
      for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        try {
          templates.push((await this.read(source + ":" + entry.name)).option);
        } catch (error) {
          logger.warn("画布模板无法加载", {
            key: source + ":" + entry.name,
            error,
          });
          issues.push(`模板 ${entry.name} 无法加载，请检查清单和入口文件`);
        }
      }
    }
    return {
      templates: templates.sort((a, b) => a.key.localeCompare(b.key, "en")),
      issues,
    };
  }
  async copy(
    key: string,
    revision: string,
    destination: string,
    signal: AbortSignal
  ) {
    const template = await this.read(key);
    if (template.option.revision !== revision)
      canvasFailure("CANVAS_TEMPLATE_CONFLICT", "模板已更新，请刷新后重新选择");
    for (const relative of template.files) {
      signal.throwIfAborted();
      const from = await containedApplicationPath(template.filesRoot, relative),
        to = await containedApplicationPath(destination, relative);
      const value = await readCanvasBytes(from, 64 * 1024 * 1024);
      if (!value.bytes)
        canvasFailure(
          "CANVAS_TEMPLATE_CONFLICT",
          "模板文件已变化，请刷新后重新选择"
        );
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.writeFile(to, value.bytes, { flag: "wx" });
    }
    if ((await this.read(key)).option.revision !== revision)
      canvasFailure("CANVAS_TEMPLATE_CONFLICT", "模板已更新，请刷新后重新选择");
    return template.option;
  }
}
