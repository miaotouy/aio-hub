// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { FileOperatorSettingsRepository } from "@/backend/file-operator/settings";
import type { FileOperatorSettingsSave } from "@/shared/file-operator/settings";
let root: string;
let workspace: string;
let repository: FileOperatorSettingsRepository;
vi.mock("@/services/file-operator-settings-client", () => ({
  fileOperatorSettingsClient: {
    read: () => repository.read(),
    save: (command: FileOperatorSettingsSave) => repository.save(command),
  },
}));

const { invoke, parseDocx } = vi.hoisted(() => ({
  invoke: vi.fn(),
  parseDocx: vi.fn(),
}));
vi.mock("@/platform/native/core", () => ({ invoke }));
vi.mock("@/utils/appPath", () => ({
  getAppWorkDir: async () => workspace,
  getAppConfigDir: async () => root,
}));
vi.mock("@/utils/docxParser", () => ({ parseDocx }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
import { DEFAULT_CONFIG } from "../config";

let actions: typeof import("../actions");
const original = {
  ...DEFAULT_CONFIG,
  allowedDirectories: ["C:/Custom"],
  blackListRules: [
    { id: "private", path: "C:/Custom/private", type: "block" as const },
  ],
  enableAuditLog: false,
};

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-file-workspace-"));
  workspace = path.join(root, "workspace");
  await fs.mkdir(path.join(root, "aio-file-operator"));
  await fs.writeFile(
    path.join(root, "aio-file-operator/config.json"),
    JSON.stringify(original)
  );
  repository = new FileOperatorSettingsRepository(root);
  invoke.mockImplementation(async (command: string, args: any) => {
    if (command === "resolve_path_for_security") return args.path;
    if (command === "get_file_metadata") return { size: 4, isFile: true };
    if (command === "convert_legacy_document")
      return path.join(workspace, "conversions/document-1/note.docx");
    if (command === "read_file_binary") return [1, 2, 3, 4];
    return null;
  });
  parseDocx.mockResolvedValue({ text: "first\nsecond\n" });
  actions = await import("../actions");
  await actions.ensureInitialized();
});

afterAll(async () => {
  await repository?.close();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

describe("常驻工作目录", () => {
  // 保护后台保存态与兼容读取契约：工作目录、已有规则及后续撤权均从真实配置取得。
  it("adds the workspace to existing configuration and preserves user policy", async () => {
    const config = await actions.getConfig();
    expect(config.allowedDirectories).toEqual(["C:/Custom", workspace]);
    expect(config.blackListRules).toEqual(original.blackListRules);
    expect(config.sandboxMode).toBe("whitelist");
    expect((await actions.configManager.load()).allowedDirectories).toEqual(
      config.allowedDirectories
    );
    expect(await actions.getWorkingDirectory()).toBe(workspace);
    const { AioFileOperatorRegistry } =
      await import("../aio-file-operator.registry");
    expect(
      await new AioFileOperatorRegistry().get_working_directory()
    ).toMatchObject({
      success: true,
      data: { path: workspace },
    });
  });

  // 保护旧格式读取的转换链路与按行读取；内部解析器可替换，公开返回保持稳定。
  it("reads converted legacy documents while keeping the data-root boundary", async () => {
    const result = await actions.readFile("C:/Custom/note.doc", 2, 2);
    expect(result).toMatchObject({
      success: true,
      data: {
        content: "second\n",
        lineRange: { startLine: 2, endLine: 2, returnedLines: 1 },
      },
    });
    expect(
      (await actions.readFile(path.join(root, "config.json"))).success
    ).toBe(false);
    expect(
      (await actions.readFile(path.join(root, "workspace-other/note.txt")))
        .success
    ).toBe(false);
  });

  it("retains the managed workspace across saves and still enforces explicit block rules", async () => {
    await actions.setConfig({ allowedDirectories: [] });
    expect((await actions.getConfig()).allowedDirectories).toEqual([workspace]);
    const current = await repository.read();
    await repository.save({
      operationId: crypto.randomUUID(),
      expectedRevision: current.revision,
      config: {
        ...current.config,
        blackListRules: [
          {
            id: "blocked",
            path: path.join(workspace, "private"),
            type: "block",
          },
        ],
      },
    });
    expect(
      (await actions.readFile(path.join(workspace, "private/note.txt"))).success
    ).toBe(false);
    expect(
      (await actions.readFile(path.join(workspace, "conversions/note.docx")))
        .success
    ).toBe(true);
  });
});
