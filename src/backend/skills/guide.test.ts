// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import guide from "../../config/agent-presets/agent-config-wizard";
import { createSkillTools } from "./management";
import { createFileOperatorTool } from "../file-operator/runtime";
import { createToolFixture } from "../tools/__tests__/fixture";
import type { ToolArguments } from "../../shared/runtime/tools";

it("lets the guide activate installed material, search it and read a matching chapter through its saved permissions", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aio-guide-"));
  const root = path.join(directory, "data");
  const builtinRoot = path.join(directory, "builtin");
  const source = path.join(builtinRoot, "aio-guide");
  await fs.mkdir(path.join(source, "references"), { recursive: true });
  const template = await fs.readFile("scripts/docs/aio-guide/SKILL.md", "utf8");
  await fs.writeFile(
    path.join(source, "SKILL.md"),
    template.replace("{{version}}", "fixture")
  );
  const chapter = "# 虚拟渠道\n\n打开渠道与模型，选择虚拟渠道。\n";
  await fs.writeFile(path.join(source, "references/chapter.md"), chapter);
  const references = path.join(root, "skills/aio-guide/references");
  const owner = createToolFixture(
    ...createSkillTools(root, { builtinRoot }),
    createFileOperatorTool(root, {
      loadPolicy: async () => ({
        sandboxMode: "whitelist",
        allowedDirectories: [references],
        blackListRules: [],
        maxFileSize: 1024 * 1024,
      }),
    })
  );
  try {
    await owner.ready;
    await owner.client.execute("skill-manager", "install_builtin_skill", {
      skillId: "aio-guide",
    });
    const { priority: _priority, builtinSkillIds: _skills, ...config } = guide;
    const agent = owner.saveAgent(config);
    const reference = {
      id: agent.id,
      expectedRevision: agent.repositoryRevision,
    };
    const scope = await owner.discovery.createScope(reference);
    const definitions = scope.getToolDefinitions();
    expect(
      definitions
        .flatMap(({ toolId, methods }) =>
          methods.map(({ name }) => `${toolId}.${name}`)
        )
        .sort()
    ).toEqual([
      "aio-file-operator.read_file",
      "aio-file-operator.search_content",
      "skill:system.skill_get",
      "skill:system.skill_list_dir",
      "skill:system.skill_read_file",
    ]);
    const execute = <T>(toolId: string, method: string, args: ToolArguments) =>
      owner.client.executeAgent<T>({
        operationId: crypto.randomUUID(),
        agent: reference,
        toolId,
        method,
        args,
      });
    const instruction = await execute<string>("skill:system", "skill_get", {
      skill_id: "aio-guide",
    });
    expect(
      JSON.parse(instruction.match(/^技能目录（绝对路径）: (.+)$/m)![1])
    ).toBe(await fs.realpath(path.dirname(references)));
    const search = await execute<any>("aio-file-operator", "search_content", {
      directoryPath: references,
      query: "虚拟渠道",
      extensions: ["md"],
    });
    expect(search.data.matches[0].relativePath).toBe("chapter.md");
    const read = await execute<any>("aio-file-operator", "read_file", {
      path: path.join(references, search.data.matches[0].relativePath),
    });
    expect(read.data.content).toBe(chapter);
  } finally {
    await owner.runtime.shutdown();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it("summarizes large resource catalogs and preserves on-demand navigation", async () => {
  const { skillInstruction } =
    await import("../../background-runtime/skills/skill-agent");
  const instruction = skillInstruction(
    {
      name: "manual",
      description: "Manual",
      instructions: "Read references/index.md first.",
      basePath: "/skills/manual",
      source: "user",
      scripts: [],
      files: Array.from({ length: 100 }, (_, index) => ({
        name: `chapter-${index}.md`,
        relativePath: `references/chapter-${index}.md`,
        size: 1000,
        mimeType: "text/markdown",
      })),
    },
    {},
    process.platform
  );
  expect(instruction).toContain("references/`（100 个文件");
  expect(instruction).toContain("search_content");
  expect(instruction).toContain("skill_list_dir");
  expect(instruction.length).toBeLessThan(2500);
});
