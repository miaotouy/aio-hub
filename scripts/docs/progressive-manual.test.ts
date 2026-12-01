// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { action, field, group } from "../../src/shared/manual/builders";
import { compileOperationMap } from "./operation-map";
import { progressiveManual } from "./progressive-manual";
import { createUiManual } from "./ui-manual";
import agents from "../../src/tools/agent-manager/agent-manager.operation-map";
import skills from "../../src/tools/skill-manager/skill-manager.operation-map";
import knowledge from "../../src/tools/knowledge-base/knowledge-base.operation-map";
import channels from "../../src/tools/channel-manager/channel-manager.operation-map";

describe("progressive manual", () => {
  it("keeps standalone task context, save behavior and parent confirmations across file boundaries", () => {
    const map = compileOperationMap("example", "Example", "test", {
      summary: "Example",
      operations: [
        group(
          "workspace",
          "Workspace",
          "Open workspace",
          [
            group(
              "dialog",
              "Dialog",
              "Open dialog",
              [
                action(
                  "commit",
                  "Commit",
                  "Click commit",
                  "Replaces existing data",
                  { inputs: [field("Mode", "Choose scope")] }
                ),
              ],
              {
                condition: "Selection exists",
                confirmation: "Confirm replacement",
                persistence: "Save on commit",
              }
            ),
            action("refresh", "Refresh", "Click refresh", "Reload list"),
          ],
          {
            kind: "workspace",
            location: { path: "/example" },
            condition: "Tool enabled",
            inputs: [field("Workspace filter")],
          }
        ),
      ],
      workflows: [
        {
          id: "replace",
          label: "Replace",
          goal: "Replace selected data",
          steps: [
            { operation: "commit", instruction: "Review and commit" },
            { operation: "workspace", instruction: "Return to workspace" },
          ],
        },
      ],
    });
    const artifacts = progressiveManual(map);
    const task = artifacts["tasks/replace.md"];
    expect(task).toContain("Open workspace → Open dialog → Click commit");
    expect(task).toContain("Tool enabled；Selection exists");
    expect(task).toContain("Save on commit");
    expect(task).toContain("Confirm replacement");
    expect(task).toContain("../references/dialog.md#commit");
    expect(task).toContain("../references/workspace.workspace.md#workspace");
    expect(artifacts["references/dialog.md"]).toContain("Choose scope");
    expect(JSON.parse(artifacts["lookup.json"]).operations).toEqual({
      workspace: { file: "index.md", anchor: "workspace" },
      dialog: { file: "topics/dialog.md", anchor: "dialog" },
      commit: { file: "topics/dialog.md", anchor: "commit" },
      refresh: { file: "topics/workspace.md", anchor: "refresh" },
    });
  });

  it.each(Object.entries({ agents, skills, knowledge, channels }))(
    "resolves every published operation and Markdown link for %s",
    (id, source) => {
      const map = compileOperationMap(id, id, "test", source);
      const artifacts = progressiveManual(map);
      const lookup = JSON.parse(artifacts["lookup.json"]).operations as Record<
        string,
        { file: string; anchor: string }
      >;
      expect(Object.keys(lookup).sort()).toEqual(
        map.nodes.map((node) => node.id).sort()
      );
      for (const node of map.nodes) {
        const target = lookup[node.id];
        expect(artifacts[target.file]).toContain(
          `<a id="${target.anchor}"></a>`
        );
      }
      for (const [path, content] of Object.entries(artifacts).filter(([path]) =>
        path.endsWith(".md")
      )) {
        for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
          const [target, anchor] = match[1].split("#");
          const resolved = posix.normalize(
            posix.join(posix.dirname(path), target)
          );
          if (resolved === "../../index.md") continue;
          expect(artifacts, `${path} → ${match[1]}`).toHaveProperty([resolved]);
          if (anchor)
            expect(artifacts[resolved]).toContain(`<a id="${anchor}"></a>`);
        }
      }
    }
  );

  it("publishes a compact application catalog pointing to the module snapshot", () => {
    const { artifacts } = createUiManual(
      "test",
      [
        {
          definition: {
            id: "skills",
            name: "Skills",
            path: "/skills",
            category: [],
            version: "1",
          },
          source: "example.ts",
          operationMap: skills,
        },
      ],
      [],
      []
    );
    const catalog = JSON.parse(artifacts["catalog.json"]);
    expect(catalog.schemaVersion).toBe(2);
    expect(catalog.tools[0].manual.operations).toEqual({
      summary: skills.summary,
      index: "manual/skills/index.md",
      lookup: "manual/skills/lookup.json",
      data: "operations/skills.json",
    });
    expect(
      JSON.parse(artifacts[catalog.tools[0].manual.operations.data]).nodes
        .length
    ).toBeGreaterThan(0);
    expect(artifacts[catalog.tools[0].manual.operations.index]).toContain(
      "操作导航"
    );
  });
});
