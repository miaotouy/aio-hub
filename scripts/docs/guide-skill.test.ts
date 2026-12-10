// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import ts from "typescript";
import path from "node:path";
import { guideApi } from "./guide-api";
import { guideMarkdown } from "./build-guide-skill";

it("removes documentation wrappers while preserving HTML and macros inside fenced examples", () => {
  const source =
    "---\ntitle: example\n---\n<div v-pre>\n# Test\n```html\n<div v-pre>\n{{char}}\n</div>\n```\n</div>\n";
  expect(guideMarkdown(source)).toBe(
    "# Test\n```html\n<div v-pre>\n{{char}}\n</div>\n```\n"
  );
});

it("includes transitive local configuration types from imports and barrel exports", () => {
  const artifacts = guideApi(path.resolve("."));
  const declarations = new Set<string>();
  for (const content of Object.values(artifacts)) {
    for (const match of content.matchAll(/```typescript\n([\s\S]*?)\n```/g)) {
      const source = ts.createSourceFile(
        "reference.ts",
        match[1],
        ts.ScriptTarget.Latest,
        true
      );
      for (const statement of source.statements)
        if (
          (ts.isInterfaceDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement)) &&
          statement.name
        )
          declarations.add(statement.name.text);
    }
  }
  for (const type of [
    "AgentBaseConfig",
    "AgentExportFile",
    "ChatMessageNode",
    "MessagePart",
    "AgentSkillAccess",
    "LlmParameters",
    "PresetComposition",
  ])
    expect(declarations.has(type), type).toBe(true);
});
