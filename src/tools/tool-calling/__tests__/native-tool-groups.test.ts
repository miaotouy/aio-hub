// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { groupNativeToolDeclarations } from "../components/nativeToolGroups";
import type { NativeToolDeclaration } from "@/shared/tool-calling/native-declarations";

const declaration = (name: string, label: string): NativeToolDeclaration => ({
  type: "function",
  function: {
    name,
    description: `${label}\n\n说明正文`,
    parameters: { type: "object", properties: {} },
  },
});

describe("native tool groups", () => {
  it("groups by tool identity, retains method labels and adds the method estimates", () => {
    const declarations = [
      declaration("read", "文件 / 文本 / 读取"),
      declaration("write", "文件 / 文本 / 写入"),
      declaration("remote", "文件 / 文本 / 读取"),
    ];
    const groups = groupNativeToolDeclarations(declarations, [
      {
        name: "read",
        toolId: "local",
        toolName: "文件 / 文本",
        methodName: "读取",
        tokenCount: 30,
        charCount: 80,
      },
      {
        name: "write",
        toolId: "local",
        toolName: "文件 / 文本",
        methodName: "写入",
        tokenCount: 70,
        charCount: 180,
      },
      {
        name: "remote",
        toolId: "remote",
        toolName: "文件 / 文本",
        methodName: "读取",
        tokenCount: 20,
        charCount: 60,
      },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      name: "文件 / 文本",
      tokenCount: 100,
      charCount: 260,
    });
    expect(groups[0].methods.map((method) => method.name)).toEqual([
      "读取",
      "写入",
    ]);
    expect(groups[1].methods[0].declaration.function.name).toBe("remote");
    expect(groups.reduce((sum, group) => sum + group.tokenCount!, 0)).toBe(120);
  });

  it("groups older previews by their generated label and leaves missing estimates unavailable", () => {
    const groups = groupNativeToolDeclarations(
      [
        declaration("read", "文件工具 / 读取文件"),
        declaration("write", "文件工具 / 写入文件"),
        declaration("shell", "进程 / Shell"),
      ],
      [{ name: "read", tokenCount: 30, charCount: 80 }]
    );
    expect(
      groups.map((group) => [
        group.name,
        group.methods.map((method) => method.name),
      ])
    ).toEqual([
      ["文件工具", ["读取文件", "写入文件"]],
      ["进程", ["Shell"]],
    ]);
    expect(groups[0].tokenCount).toBeUndefined();
    expect(groups[0].charCount).toBeUndefined();
  });
});
