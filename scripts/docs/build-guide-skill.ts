// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { compileUiManual } from "./compile-ui-manual";
import { guideApi } from "./guide-api";

/** Keep text/code literal while removing wrappers used only by the documentation site. */
export function guideMarkdown(content: string): string {
  const lines = content
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .split(/\r?\n/);
  let fence = "",
    wrappers = 0;
  return (
    lines
      .filter((line) => {
        const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker) {
          if (!fence) fence = marker;
          else if (marker[0] === fence[0] && marker.length >= fence.length)
            fence = "";
          return true;
        }
        if (fence) return true;
        if (line.trim() === "<div v-pre>") {
          wrappers++;
          return false;
        }
        if (wrappers && line.trim() === "</div>") {
          wrappers--;
          return false;
        }
        return true;
      })
      .join("\n")
      .trim() + "\n"
  );
}

export async function buildGuideSkill() {
  const { root, version, artifacts: manual } = await compileUiManual();
  const artifacts: Record<string, string> = {};
  for (const [filename, content] of Object.entries(manual)) {
    if (!filename.endsWith(".md") || filename.startsWith("operations/"))
      continue;
    artifacts[`references/ui/${filename}`] = content
      .replace(/^.*\[操作目录与任务流程\].*$/gm, "")
      .replace(/ · \[交互预览\]\([^)]+\)/g, "")
      .replace(
        /(?<![\w/])docs\/(user-guide\/[^\s)]+\.md(?:#[^\s)]*)?)/g,
        (_match, document: string) => {
          const relative = path.posix.relative(
            path.posix.dirname(`references/ui/${filename}`),
            `references/docs/${document}`
          );
          return `[用户手册](${relative})`;
        }
      );
  }
  const docsRoot = path.join(root, "docs/user-guide");
  const documents = (await fs.readdir(docsRoot, { recursive: true }))
    .filter((filename) => filename.endsWith(".md"))
    .map((filename) => filename.replaceAll("\\", "/"))
    .sort();
  const index = [
    "# 用户文档目录",
    "",
    "根据问题选择对应教程；界面操作细节可同时查阅功能目录中的任务和专题。",
    "",
  ];
  for (const relative of documents) {
    const content = guideMarkdown(
      await fs.readFile(path.join(docsRoot, relative), "utf8")
    );
    const title = /^#\s+(.+)$/m.exec(content)?.[1] ?? relative;
    artifacts[`references/docs/user-guide/${relative}`] = content;
    index.push(`- [${title}](user-guide/${relative})`);
  }
  artifacts["references/docs/index.md"] = index.join("\n") + "\n";
  for (const [filename, content] of Object.entries(guideApi(root)))
    artifacts[`references/api/${filename}`] = content;
  const template = await fs.readFile(
    path.join(root, "scripts/docs/aio-guide/SKILL.md"),
    "utf8"
  );
  const digest = createHash("sha256");
  digest.update(template);
  for (const [filename, content] of Object.entries(artifacts).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    digest.update(filename);
    digest.update(content);
  }
  const materialVersion = `${version}-${digest.digest("hex").slice(0, 12)}`;
  artifacts["SKILL.md"] = template.replace("{{version}}", materialVersion);
  const output = path.resolve(root, "public/skills/aio-guide");
  if (path.dirname(output) !== path.resolve(root, "public/skills"))
    throw new Error("手册输出目录应位于随包技能目录内");
  // Stable inputs keep the installed material version and dev file watchers quiet.
  if (
    (await fs
      .readFile(path.join(output, "SKILL.md"), "utf8")
      .catch(() => "")) !== artifacts["SKILL.md"]
  ) {
    await fs.rm(output, { recursive: true, force: true });
    for (const [filename, content] of Object.entries(artifacts)) {
      const target = path.join(output, filename);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
    }
  }
  console.log(
    `AIO Hub 使用手册：${Object.keys(artifacts).length} 个文件 → ${output}`
  );
  return { output, artifacts, materialVersion };
}

if (import.meta.main) await buildGuideSkill();
