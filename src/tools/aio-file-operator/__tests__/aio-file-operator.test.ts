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

/**
 * aio-file-operator 单元测试
 * 覆盖所有 agentCallable 方法、安全策略、审计日志、换行符转换
 */
vi.mock(
  "@/services/file-operator-settings-client",
  async () => import("@/test/file-operator-settings-fixture")
);
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { AioFileOperatorRegistry } from "../aio-file-operator.registry";
import * as actions from "../actions";
import { toolRegistryManager } from "@/services/registry";
import { executeToolRequests } from "../../tool-calling/core/executor";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";

// ==================== Mock Tauri invoke ====================
// 使用 vi.hoisted 确保 mock 在 vi.mock 工厂之前初始化
const { mockInvoke } = vi.hoisted(() => {
  return { mockInvoke: vi.fn() };
});

vi.mock("@/platform/native/core", () => ({
  invoke: mockInvoke,
}));

// ==================== 辅助函数 ====================

/** 设置沙箱为黑名单模式且黑名单为空，允许任意路径 */
async function allowAllPaths() {
  await actions.setConfig({
    sandboxMode: "blacklist",
    blackListRules: [],
    maxFileSize: 10 * 1024 * 1024,
  });
}

/** 设置沙箱为白名单模式，仅允许指定目录 */
async function whitelistDirs(dirs: string[]) {
  await actions.setConfig({
    sandboxMode: "whitelist",
    allowedDirectories: dirs,
    blackListRules: [],
  });
}

/** 重置 invoke mock */
function resetInvokeMock() {
  mockInvoke.mockReset();
}

// ==================== 测试套件 ====================

describe("AioFileOperator Registry", () => {
  let registry: AioFileOperatorRegistry;

  beforeAll(async () => {
    registry = new AioFileOperatorRegistry();
    await toolRegistryManager.register(registry);
  });

  afterAll(async () => {
    await toolRegistryManager.unregister(registry.id);
  });

  // ==================== writeFile ====================

  describe("writeFile", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("文件不存在时应成功创建", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/new-file.txt",
        content: "hello world",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功写入文件");
    });

    it("文件已存在且 allowOverwrite=true 时应覆盖写入", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return true;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/exists.txt",
        content: "overwritten",
        allowOverwrite: true,
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("已覆盖写入");
    });

    it("自动重命名目标解析到白名单外时保留原文件并拒绝写入", async () => {
      await whitelistDirs(["C:/Safe"]);
      mockInvoke.mockImplementation(async (command: string, args: any) => {
        if (command === "resolve_path_for_security")
          return args.path === "C:/Safe/report(1).txt"
            ? "C:/Outside/new.txt"
            : args.path;
        if (command === "path_exists")
          return args.path === "C:/Safe/report.txt";
        return null;
      });
      const result = await registry.write_file({
        path: "C:/Safe/report.txt",
        content: "fixture",
      });
      expect(result.success).toBe(false);
      expect(
        mockInvoke.mock.calls.some(
          ([command]) => command === "write_text_file_force"
        )
      ).toBe(false);
    });

    it("文件已存在且 allowOverwrite=false 时应自动累加序号", async () => {
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "path_exists") {
          // 原路径存在，累加路径不存在
          return args.path === "C:/test/exists.txt";
        }
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/exists.txt",
        content: "new content",
        allowOverwrite: false,
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("已保存为");
      expect(result.data.path).toContain("(1)");
    });

    it("overwritePolicy=always 时忽略 allowOverwrite 参数直接覆盖", async () => {
      await actions.setConfig({ overwritePolicy: "always" });
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return true;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/exists.txt",
        content: "forced overwrite",
        allowOverwrite: false,
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("已覆盖写入");
    });

    it("overwritePolicy=never 时即使 allowOverwrite=true 也不覆盖", async () => {
      await actions.setConfig({ overwritePolicy: "never" });
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "path_exists") {
          // 原路径存在，累加路径不存在
          return args.path === "C:/test/exists.txt";
        }
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/exists.txt",
        content: "no overwrite",
        allowOverwrite: true,
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("已保存为");
    });

    it("写入失败时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") throw new Error("磁盘已满");
        return null;
      });

      const result = await registry.write_file({
        path: "C:/test/fail.txt",
        content: "test",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("磁盘已满");
    });
  });

  // ==================== readFile ====================

  describe("readFile", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功读取普通文本文件", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 100,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        if (cmd === "read_text_file_force") return "hello world";
        return null;
      });

      const result = await registry.read_file({ path: "C:/test/readme.txt" });
      expect(result.success).toBe(true);
      expect(result.data.content).toBe("hello world");
    });

    it.each([
      ["C:\\test\\photo.PNG", "image", "image/png"],
      ["C:/test/voice.mp3", "audio", "audio/mpeg"],
      ["C:/test/clip.mp4", "video", "video/mp4"],
    ])("读取 %s 时返回本地引用，保留原文件", async (path, type, mimeType) => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return { size: 3, isFile: true, isDir: false };
        return null;
      });
      const result = await registry.read_file({ path });
      expect(result).toMatchObject({
        success: true,
        data: { path, mimeType, mediaType: type, size: 3 },
        localMedia: [
          { type, mimeType, size: 3, path: path.replace(/\\/g, "/") },
        ],
      });
      expect(mockInvoke.mock.calls.map(([command]) => command)).not.toContain(
        "import_asset_from_bytes"
      );
      const logs = await actions.getOperationLogs();
      expect(logs[logs.length - 1]?.result).toEqual({
        success: true,
        message: result.message,
        data: result.data,
      });
    });

    it("发送时从原路径读取当前内容，并重新检查访问规则", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata") return { size: 3, isFile: true };
        if (cmd === "read_file_binary") return [9, 8, 7];
        return null;
      });
      const result = await registry.read_file({ path: "C:/test/photo.png" });
      const path = result.localMedia![0].path;
      expect(new Uint8Array(await actions.readLocalMediaFile(path))).toEqual(
        new Uint8Array([9, 8, 7])
      );
      await whitelistDirs(["C:/Other"]);
      await expect(actions.readLocalMediaFile(path)).rejects.toThrow(
        "安全沙箱拦截"
      );
    });

    it("路径改为审批区后要求重新审批，并读取已批准文件", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata") return { size: 3, isFile: true };
        if (cmd === "read_file_binary") return [1, 2, 3];
        return null;
      });
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "approval", path: "C:/test", type: "approve" }],
      });
      await expect(
        actions.readLocalMediaFile("C:/test/photo.png")
      ).rejects.toThrow("重新调用 read_file");
      const approved = await registry.read_file({ path: "C:/test/photo.png" });
      expect(approved.localMedia![0].approvalGranted).toBe(true);
      expect(
        new Uint8Array(
          await actions.readLocalMediaFile(
            approved.localMedia![0].path,
            approved.localMedia![0].approvalGranted
          )
        )
      ).toEqual(new Uint8Array([1, 2, 3]));
    });

    it("媒体文件在实际读取期间增长超过上限时拒绝发送", async () => {
      await actions.setConfig({ maxFileSize: 2 });
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata") return { size: 1, isFile: true };
        if (cmd === "read_file_binary") return [1, 2, 3];
        return null;
      });
      await expect(
        actions.readLocalMediaFile("C:/test/clip.mp4")
      ).rejects.toThrow("超过限制");
      await actions.setConfig({ maxFileSize: 10 * 1024 * 1024 });
    });

    it("媒体路径越过沙箱时在读取前拦截", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.read_file({ path: "C:/Secret/photo.png" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("安全沙箱拦截");
      expect(mockInvoke.mock.calls.map(([command]) => command)).not.toContain(
        "read_file_binary"
      );
    });

    it("路径不是文件时应失败", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 0,
            isFile: false,
            isDir: true,
            modified: null,
            created: null,
          };
        return null;
      });

      const result = await registry.read_file({ path: "C:/test/dir" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("不是文件");
    });

    it("文件超过大小限制时应失败", async () => {
      await actions.setConfig({ maxFileSize: 1024 }); // 1KB
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 2048,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        return null;
      });

      const result = await registry.read_file({ path: "C:/test/large.txt" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("超过限制");
    });
  });

  describe("文本读取行范围", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
      mockInvoke.mockImplementation(async (command: string) => {
        if (command === "get_file_metadata")
          return { size: 12, isFile: true, isDir: false };
        if (command === "read_text_file_force") return "甲\r\n\r\n乙\r\n丙";
        return null;
      });
    });
    // 保护公开读取契约：1-based 包含边界、原换行符、越界空结果和无参数兼容。
    it("按行返回内容与完整行数，保留空行和 CRLF", async () => {
      const result = await registry.read_file({
        path: "C:/test/range.md",
        startLine: 2,
        endLine: 3,
      });
      expect(result.data).toMatchObject({
        content: "\r\n乙\r\n",
        lineRange: {
          startLine: 2,
          endLine: 3,
          totalLines: 4,
          returnedLines: 2,
        },
      });
      const full = await registry.read_file({ path: "C:/test/range.md" });
      expect(full.data.content).toBe("甲\r\n\r\n乙\r\n丙");
      const beyond = await registry.read_file({
        path: "C:/test/range.md",
        startLine: 99,
      });
      expect(beyond.data).toMatchObject({
        content: "",
        lineRange: { returnedLines: 0, totalLines: 4 },
      });
    });
    it.each([
      { startLine: 0 },
      { startLine: 1.5 },
      { startLine: 3, endLine: 2 },
    ])("非法行范围在读取内容前拒绝：%j", async (range) => {
      expect(
        (await registry.read_file({ path: "C:/test/range.md", ...range }))
          .success
      ).toBe(false);
      expect(
        mockInvoke.mock.calls.some(
          ([command]) => command === "read_text_file_force"
        )
      ).toBe(false);
    });
  });

  // ==================== deleteFile ====================

  describe("deleteFile", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功删除文件（移入回收站）", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "delete_file_to_trash") return true;
        return null;
      });

      const result = await registry.delete_file({
        path: "C:/test/to-delete.txt",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("已移入回收站");
    });

    it("删除失败时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "delete_file_to_trash") throw new Error("权限不足");
        return null;
      });

      const result = await registry.delete_file({
        path: "C:/test/protected.txt",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("权限不足");
    });
  });

  // ==================== appendFile ====================

  describe("appendFile", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功追加内容到文件", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "append_file_force") return true;
        return null;
      });

      const result = await registry.append_file({
        path: "C:/test/log.txt",
        content: "new line\n",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功追加");
    });

    it("追加失败时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "append_file_force") throw new Error("文件不存在");
        return null;
      });

      const result = await registry.append_file({
        path: "C:/test/missing.txt",
        content: "data",
      });
      expect(result.success).toBe(false);
    });
  });

  describe("文件修改大小与并发契约", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    // UTF-8 字节上限、写后大小与原文件保留是公开行为；重构内部调用仍应稳定。
    it("写入和 Diff 按 UTF-8 字节限制，超限时保留原文件", async () => {
      await actions.setConfig({ maxFileSize: 6 });
      let disk = "中文";
      mockInvoke.mockImplementation(async (command: string, args: any) => {
        if (command === "read_text_file_force") return disk;
        if (command === "write_text_file_force") {
          disk = args.content;
          return null;
        }
        return null;
      });
      expect(
        (
          await registry.write_file({
            path: "C:/test/size.md",
            content: "中文a",
          })
        ).success
      ).toBe(false);
      expect(
        (
          await registry.apply_diff({
            path: "C:/test/size.md",
            search: "中",
            replace: "中文",
          })
        ).success
      ).toBe(false);
      expect(disk).toBe("中文");
      expect(
        mockInvoke.mock.calls.some(([cmd]) => cmd === "write_text_file_force")
      ).toBe(false);
    });

    // 保护自动重命名与显式目标交叉写入时的内容保留，断言公开结果而非锁实现。
    it("自动重命名目标与并发写入目标冲突时，两份内容均保留", async () => {
      await actions.setConfig({ overwritePolicy: "never" });
      const files = new Map([["C:/test/report.md", "original"]]);
      mockInvoke.mockImplementation(async (command: string, args: any) => {
        if (command === "resolve_path_for_security") return args.path;
        if (command === "path_exists") return files.has(args.path);
        if (command === "write_text_file_force") {
          // 模拟 IPC 调度窗口，让两个已经选择目标的请求交错到达磁盘。
          await new Promise((resolve) => setTimeout(resolve, 10));
          if (args.overwrite === false && files.has(args.path))
            throw new Error("file already exists");
          files.set(args.path, args.content);
        }
        return null;
      });
      const results = await Promise.all([
        registry.write_file({ path: "C:/test/report.md", content: "first" }),
        registry.write_file({
          path: "C:/test/report(1).md",
          content: "second",
        }),
      ]);
      expect(results.map((result) => result.success)).toEqual([true, true]);
      expect(new Set(results.map((result) => result.data.path)).size).toBe(2);
      expect(files.get("C:/test/report.md")).toBe("original");
      expect(results.map((result) => files.get(result.data.path))).toEqual([
        "first",
        "second",
      ]);
    });

    it("同文件别名的 Diff 串行，独立文件仍能写入，排队取消后停止修改", async () => {
      let disk = "old";
      let release!: () => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reads: string[] = [];
      mockInvoke.mockImplementation(async (command: string, args: any) => {
        if (command === "resolve_path_for_security")
          return args.path.replace(/alias/i, "same");
        if (command === "read_text_file_force") {
          reads.push(args.path);
          return disk;
        }
        if (command === "write_text_file_force") {
          if (args.content === "middle") {
            entered();
            await gate;
          }
          disk = args.content;
        }
        return null;
      });
      const first = registry.apply_diff({
        path: "C:/test/same.md",
        search: "old",
        replace: "middle",
      });
      await started;
      const second = registry.apply_diff({
        path: "c:/test/alias.md",
        search: "middle",
        replace: "new",
      });
      const controller = new AbortController();
      const cancelled = registry.append_file(
        { path: "C:/test/same.md", content: "ignored" },
        { signal: controller.signal } as any
      );
      const independent = await registry.append_file({
        path: "C:/test/other.md",
        content: "ok",
      });
      expect(independent.success).toBe(true);
      expect(reads).toEqual(["C:/test/same.md"]);
      controller.abort();
      release();
      const results = await Promise.all([first, second, cancelled]);
      expect(results.map((r) => r.success)).toEqual([true, true, false]);
      expect(disk).toBe("new");
      expect(
        mockInvoke.mock.calls.filter(
          ([cmd, args]) =>
            cmd === "append_file_force" && args.path.endsWith("same.md")
        )
      ).toHaveLength(0);
    });

    it("双路径交叉操作与失败后的后续操作都能完成", async () => {
      let active = 0,
        peak = 0,
        fail = true;
      mockInvoke.mockImplementation(async (command: string) => {
        if (command === "inspect_file_operation") return { status: "allow" };
        if (command === "copy_path_force") {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active--;
          if (fail) {
            fail = false;
            throw new Error("copy failed");
          }
        }
        return null;
      });
      const result = await Promise.all([
        registry.copy_file({
          sourcePath: "C:/test/a",
          targetPath: "C:/test/b",
        }),
        registry.copy_file({
          sourcePath: "C:/test/b",
          targetPath: "C:/test/a",
        }),
      ]);
      expect(result.map((r) => r.success)).toEqual([false, true]);
      expect(peak).toBe(1);
    });
  });

  // ==================== listDirectory ====================

  describe("listDirectory", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功列出目录内容", async () => {
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "list_directory") return ["file1.txt", "subdir"];
        if (cmd === "get_file_metadata") {
          if (args.path.endsWith("file1.txt"))
            return {
              size: 500,
              isFile: true,
              isDir: false,
              modified: 1234567890,
              created: 1234567800,
            };
          if (args.path.endsWith("subdir"))
            return {
              size: 0,
              isFile: false,
              isDir: true,
              modified: null,
              created: null,
            };
        }
        return null;
      });

      const result = await registry.list_directory({ path: "C:/test" });
      expect(result.success).toBe(true);
      expect(result.data.entries).toHaveLength(2);
      expect(result.data.entries[0].name).toBe("file1.txt");
      expect(result.data.entries[0].isDirectory).toBe(false);
      expect(result.data.entries[1].name).toBe("subdir");
      expect(result.data.entries[1].isDirectory).toBe(true);
    });

    it("获取元数据失败时应跳过该条目", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "list_directory") return ["bad-file.txt"];
        if (cmd === "get_file_metadata") throw new Error("无法读取");
        return null;
      });

      const result = await registry.list_directory({ path: "C:/test" });
      expect(result.success).toBe(true);
      expect(result.data.entries).toHaveLength(1);
      expect(result.data.entries[0].size).toBe(0);
    });
  });

  // ==================== createDirectory ====================

  describe("createDirectory", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功创建目录", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "create_dir_force") return true;
        return null;
      });

      const result = await registry.create_directory({
        path: "C:/test/new-dir",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功创建目录");
    });

    it("创建失败时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "create_dir_force") throw new Error("路径无效");
        return null;
      });

      const result = await registry.create_directory({
        path: "C:/invalid/path",
      });
      expect(result.success).toBe(false);
    });
  });

  // ==================== pathExists ====================

  describe("pathExists", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("路径存在时应返回 exists=true", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return true;
        return null;
      });

      const result = await registry.path_exists({ path: "C:/test/exists.txt" });
      expect(result.success).toBe(true);
      expect(result.data.exists).toBe(true);
    });

    it("路径不存在时应返回 exists=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        return null;
      });

      const result = await registry.path_exists({
        path: "C:/test/missing.txt",
      });
      expect(result.success).toBe(true);
      expect(result.data.exists).toBe(false);
    });
  });

  // ==================== applyDiff ====================

  describe("applyDiff", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("应成功应用精确匹配的 Diff", async () => {
      const originalContent = "line1\nline2\nline3\n";
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "read_text_file_force") return originalContent;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.apply_diff({
        path: "C:/test/file.ts",
        search: "line2",
        replace: "line2-modified",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功应用 Diff");
      expect(result.data.strategy).toBe("exact");
    });

    it("空 search 时应追加内容到文件末尾", async () => {
      const originalContent = "line1\nline2\n";
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "read_text_file_force") return originalContent;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.apply_diff({
        path: "C:/test/file.ts",
        search: "",
        replace: "line3",
      });
      expect(result.success).toBe(true);
      expect(result.data.strategy).toBe("exact");
    });

    it("匹配失败时应返回 success=false", async () => {
      const originalContent = "completely\ndifferent\ncontent\n";
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "read_text_file_force") return originalContent;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.apply_diff({
        path: "C:/test/file.ts",
        search: "nonexistent text block that cannot be matched",
        replace: "new content",
      });
      expect(result.success).toBe(false);
    });

    it("应支持 startLine 参数消歧义", async () => {
      const originalContent = "line1\nline2\nline1\nline2\n";
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "read_text_file_force") return originalContent;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      const result = await registry.apply_diff({
        path: "C:/test/file.ts",
        search: "line1\nline2",
        replace: "modified1\nmodified2",
        startLine: 3,
      });
      expect(result.success).toBe(true);
      // 应该匹配到第3行开始的 line1\nline2
      expect(result.data.matchRange[0]).toBe(3);
    });
  });

  // ==================== 安全策略 ====================

  describe("安全策略 (Security Policy)", () => {
    beforeEach(async () => {
      resetInvokeMock();
    });

    it("白名单模式下，路径不在白名单中应被拦截", async () => {
      await whitelistDirs(["C:/Users/test/Desktop"]);

      const result = await registry.read_file({
        path: "C:/Windows/System32/config",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("安全沙箱拦截");
    });

    it("白名单模式下，路径在白名单中应允许", async () => {
      await whitelistDirs(["C:/Users/test/Desktop"]);
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 100,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        if (cmd === "read_text_file_force") return "safe content";
        return null;
      });

      const result = await registry.read_file({
        path: "C:/Users/test/Desktop/file.txt",
      });
      expect(result.success).toBe(true);
    });

    it("黑名单模式下，路径匹配死区规则应被拦截", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Windows", type: "block" }],
      });

      const result = await registry.read_file({
        path: "C:/Windows/System32/test",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("死区");
    });

    it("黑名单模式下，路径匹配审批区规则应返回 approve 状态", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Sensitive", type: "approve" }],
      });

      // checkSecurityPolicy 返回 approve 时，validatePath 不会抛错（只有 block 才抛）
      // 所以操作应该继续执行
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 100,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        if (cmd === "read_text_file_force") return "approved content";
        return null;
      });

      const result = await registry.read_file({
        path: "C:/Sensitive/data.txt",
      });
      expect(result.success).toBe(true);
    });

    it("黑名单模式下，路径不在任何规则中应允许", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Windows", type: "block" }],
      });
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 100,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        if (cmd === "read_text_file_force") return "safe content";
        return null;
      });

      const result = await registry.read_file({ path: "C:/Projects/code.ts" });
      expect(result.success).toBe(true);
    });
  });

  // ==================== 审计日志 ====================

  describe("审计日志 (Audit Log)", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
      await actions.setConfig({ enableAuditLog: true });
      await actions.clearLogs();
    });

    it("成功操作应记录审计日志", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      await registry.write_file({
        path: "C:/test/log-test.txt",
        content: "logged",
      });

      const logs = await actions.getOperationLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].method).toBe("writeFile");
      expect(logs[0].result.success).toBe(true);
    });

    it("失败操作也应记录审计日志", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") throw new Error("写入失败");
        return null;
      });

      await registry.write_file({
        path: "C:/test/fail-log.txt",
        content: "test",
      });

      const logs = await actions.getOperationLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].result.success).toBe(false);
    });

    it("禁用审计日志时不应记录", async () => {
      await actions.setConfig({ enableAuditLog: false });
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      await registry.write_file({
        path: "C:/test/no-log.txt",
        content: "silent",
      });

      const logs = await actions.getOperationLogs();
      expect(logs).toHaveLength(0);
    });

    // 保护规则审计的公开行为：前后状态准确、保存结果可信、实时通知可解除。
    it("新增、原地修改和删除规则应推送准确的变更，解除订阅后停止推送", async () => {
      const listener = vi.fn();
      const unsubscribe = actions.subscribeOperationLogs(listener);
      try {
        await actions.setConfig({
          blackListRules: [
            { id: "audit-rule", path: "C:/private", type: "block" },
          ],
        });
        const config = await actions.getConfig();
        config.blackListRules[0].type = "approve";
        expect((await actions.getConfig()).blackListRules[0].type).toBe(
          "block"
        );
        await actions.setConfig(config);
        await actions.setConfig({ blackListRules: [] });
        const logs = await actions.getOperationLogs();
        expect(
          logs.map((log) => ({
            method: log.method,
            params: log.params,
            success: log.result.success,
          }))
        ).toEqual([
          {
            method: "新增安全规则",
            params: { path: "C:/private", before: "无规则", after: "禁止" },
            success: true,
          },
          {
            method: "更新安全规则",
            params: { path: "C:/private", before: "禁止", after: "审批" },
            success: true,
          },
          {
            method: "删除安全规则",
            params: { path: "C:/private", before: "审批", after: "无规则" },
            success: true,
          },
        ]);
        expect(logs.every((log) => log.category === "security")).toBe(true);
        expect(listener.mock.calls.map(([entries]) => entries.length)).toEqual([
          1, 2, 3,
        ]);
        await actions.clearLogs();
        expect(listener).toHaveBeenLastCalledWith([]);
        unsubscribe();
        await actions.setConfig(config);
        expect(listener).toHaveBeenCalledTimes(4);
      } finally {
        unsubscribe();
      }
    });

    it("保存失败应保留原规则并记录失败，后续重试仍可保存", async () => {
      await actions.setConfig({
        blackListRules: [
          { id: "audit-rule", path: "C:/private", type: "block" },
        ],
      });
      await actions.clearLogs();
      const config = await actions.getConfig();
      config.blackListRules[0].type = "approve";
      const save = vi
        .spyOn(actions.configManager, "save")
        .mockRejectedValueOnce(new Error("磁盘已满"));
      try {
        await expect(actions.setConfig(config)).rejects.toThrow("磁盘已满");
        expect((await actions.getConfig()).blackListRules[0].type).toBe(
          "block"
        );
        expect(await actions.getOperationLogs()).toEqual([
          expect.objectContaining({
            params: { path: "C:/private", before: "禁止", after: "审批" },
            result: {
              success: false,
              message: expect.stringContaining("磁盘已满"),
            },
          }),
        ]);
        await actions.setConfig(config);
        expect((await actions.getConfig()).blackListRules[0].type).toBe(
          "approve"
        );
        expect(
          (await actions.getOperationLogs()).map((log) => log.result.success)
        ).toEqual([false, true]);
      } finally {
        save.mockRestore();
      }
    });

    it("连续编辑应按提交时的快照顺序记录", async () => {
      const config = await actions.getConfig();
      config.blackListRules = [
        { id: "audit-rule", path: "C:/private", type: "block" },
      ];
      const firstSave = actions.setConfig(config);
      config.blackListRules[0].type = "approve";
      const secondSave = actions.setConfig(config);
      config.blackListRules[0].type = "block";
      await Promise.all([firstSave, secondSave]);
      expect(
        (await actions.getOperationLogs()).map((log) => log.params)
      ).toEqual([
        { path: "C:/private", before: "无规则", after: "禁止" },
        { path: "C:/private", before: "禁止", after: "审批" },
      ]);
      expect((await actions.getConfig()).blackListRules[0].type).toBe(
        "approve"
      );
    });

    it("重复保存和布局变化应保持已有审计记录", async () => {
      await actions.setConfig({
        blackListRules: [
          { id: "audit-rule", path: "C:/private", type: "block" },
        ],
      });
      const logs = await actions.getOperationLogs();
      await actions.setConfig(await actions.getConfig());
      await actions.setConfig({ logPanelWidth: 400, isLogCollapsed: true });
      expect(await actions.getOperationLogs()).toEqual(logs);
    });

    it("白名单目录和沙箱模式变更应记录，审计关闭时停止记录规则", async () => {
      const previous = await actions.getConfig();
      await actions.setConfig({
        sandboxMode: "whitelist",
        allowedDirectories: [...previous.allowedDirectories, "C:/audit-work"],
      });
      expect(await actions.getOperationLogs()).toEqual([
        expect.objectContaining({
          method: "切换沙箱模式",
          params: { before: "黑名单", after: "白名单" },
        }),
        expect.objectContaining({
          method: "新增白名单目录",
          params: {
            path: "C:/audit-work",
            before: "未列入",
            after: "允许访问",
          },
        }),
      ]);
      await actions.setConfig({
        allowedDirectories: previous.allowedDirectories,
      });
      const directoryLogs = await actions.getOperationLogs();
      expect(directoryLogs[directoryLogs.length - 1]).toMatchObject({
        method: "删除白名单目录",
        params: { path: "C:/audit-work", before: "允许访问", after: "未列入" },
      });
      await actions.setConfig({ enableAuditLog: false });
      await actions.clearLogs();
      await actions.setConfig({
        blackListRules: [
          { id: "audit-rule", path: "C:/private", type: "approve" },
        ],
      });
      expect(await actions.getOperationLogs()).toEqual([]);
    });

    it("日志超过 100 条时应移除最旧的", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "path_exists") return false;
        if (cmd === "create_dir_force") return true;
        if (cmd === "write_text_file_force") return true;
        return null;
      });

      // 写入 105 次
      for (let i = 0; i < 105; i++) {
        await registry.write_file({
          path: `C:/test/file-${i}.txt`,
          content: `content ${i}`,
        });
      }

      const logs = await actions.getOperationLogs();
      expect(logs.length).toBeLessThanOrEqual(100);
    });
  });

  // ==================== 换行符处理 ====================

  describe("换行符处理 (Line Ending)", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("CRLF 文件应用 Diff 后应保持 CRLF", async () => {
      const crlfContent = "line1\r\nline2\r\nline3\r\n";
      let writtenContent = "";
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "read_text_file_force") return crlfContent;
        if (cmd === "write_text_file_force") {
          writtenContent = args.content;
          return true;
        }
        return null;
      });

      await registry.apply_diff({
        path: "C:/test/crlf.txt",
        search: "line2",
        replace: "line2-modified",
      });

      // 写入的内容应保持 CRLF
      expect(writtenContent).toContain("\r\n");
    });

    it.each([
      [
        "alpha\r\nbeta\r\ngamma\r\n",
        "beta\n",
        "BETA\n",
        "alpha\r\nBETA\r\ngamma\r\n",
      ],
      [
        "prefix beta suffix\nnext\n",
        "beta",
        "BETA",
        "prefix BETA suffix\nnext\n",
      ],
    ])(
      "精确 Diff 保留匹配范围外的内容",
      async (original, search, replace, expected) => {
        let written = "";
        mockInvoke.mockImplementation(async (command: string, args: any) => {
          if (command === "read_text_file_force") return original;
          if (command === "write_text_file_force") written = args.content;
          return null;
        });
        const result = await registry.apply_diff({
          path: "C:/test/diff.txt",
          search,
          replace,
        });
        expect(result.success).toBe(true);
        expect(written).toBe(expected);
      }
    );

    it("Rust 返回的权限错误保留在操作结果中", async () => {
      mockInvoke.mockImplementation(async (command: string) => {
        if (command === "append_file_force")
          throw "打开文件失败: Permission denied (os error 13)";
        return null;
      });
      const result = await registry.append_file({
        path: "C:/test/readonly.txt",
        content: "fixture",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("Permission denied");
    });

    it("LF 文件应用 Diff 后应保持 LF", async () => {
      const lfContent = "line1\nline2\nline3\n";
      let writtenContent = "";
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "read_text_file_force") return lfContent;
        if (cmd === "write_text_file_force") {
          writtenContent = args.content;
          return true;
        }
        return null;
      });

      await registry.apply_diff({
        path: "C:/test/lf.txt",
        search: "line2",
        replace: "line2-modified",
      });

      // 写入的内容应保持 LF（不含 \r\n）
      expect(writtenContent).not.toContain("\r\n");
      expect(writtenContent).toContain("\n");
    });
  });

  // ==================== checkSecurityPolicy ====================

  describe("checkSecurityPolicy (Registry Hook)", () => {
    beforeEach(async () => {
      resetInvokeMock();
    });

    it("白名单模式 + 路径不在白名单 → block", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Unsafe/file.txt",
      });
      expect(result.status).toBe("block");
    });

    it("白名单模式 + 路径在白名单 → allow", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Safe/file.txt",
      });
      expect(result.status).toBe("allow");
    });

    it("白名单目录前缀碰撞不应被当作子目录", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Safe-copy/file.txt",
      });
      expect(result.status).toBe("block");
    });

    it("相对路径应直接拦截", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "Safe/file.txt",
      });
      expect(result.status).toBe("block");
      expect(result.message).toContain("绝对路径");
    });

    it("符号链接解析到白名单外时应拦截", async () => {
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd !== "resolve_path_for_security") return null;
        if (args.path === "C:/Safe/link/file.txt") {
          return "C:/Secret/file.txt";
        }
        return args.path;
      });
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Safe/link/file.txt",
      });
      expect(result.status).toBe("block");
    });

    it("黑名单模式 + 路径匹配死区 → block", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Secret", type: "block" }],
      });
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Secret/data.txt",
      });
      expect(result.status).toBe("block");
    });

    it("黑名单目录前缀碰撞不应误伤相邻目录", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Secret", type: "block" }],
      });
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Secret-copy/data.txt",
      });
      expect(result.status).toBe("allow");
    });

    it("黑名单模式 + 路径匹配审批区 → approve", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Risky", type: "approve" }],
      });
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Risky/data.txt",
      });
      expect(result.status).toBe("approve");
    });

    it("非法安全配置应失败关闭", async () => {
      await actions.setConfig({ sandboxMode: "invalid" as any });
      const result = await registry.checkSecurityPolicy("read_file", {
        path: "C:/Safe/file.txt",
      });
      expect(result.status).toBe("block");
      expect(result.message).toContain("配置无效");
    });

    it("双路径操作的死区优先于另一侧审批区", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [
          { id: "approval", path: "C:/Review", type: "approve" },
          { id: "blocked", path: "C:/Secret", type: "block" },
        ],
      });
      for (const method of ["copy_file", "move_file"]) {
        expect(
          (
            await registry.checkSecurityPolicy(method, {
              sourcePath: "C:/Review/file.txt",
              targetPath: "C:/Secret/file.txt",
            })
          ).status
        ).toBe("block");
      }
    });

    it("Unix 反斜杠属于文件名，不能将不同目录视为同一白名单", async () => {
      mockInvoke.mockImplementation(async (command: string, args: any) =>
        command === "resolve_path_for_security" ? args.path : null
      );
      await whitelistDirs(["/tmp/alias\\safe"]);
      expect(
        (
          await registry.checkSecurityPolicy("read_file", {
            path: "/tmp/alias/safe/secret.txt",
          })
        ).status
      ).toBe("block");
      expect(
        (
          await registry.checkSecurityPolicy("read_file", {
            path: "/tmp/alias\\safe/own.txt",
          })
        ).status
      ).toBe("allow");
    });

    it("安全规则目录无法解析时阻断访问", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "deny", path: "C:/Secret", type: "block" }],
      });
      mockInvoke.mockImplementation(async (command: string, args: any) => {
        if (
          command === "resolve_path_for_security" &&
          args.path === "C:/Secret"
        )
          throw new Error("permission denied");
        return args?.path ?? null;
      });
      expect(
        (
          await registry.checkSecurityPolicy("read_file", {
            path: "C:/Other/file.txt",
          })
        ).status
      ).toBe("block");
    });

    it("目录内的审批规则通过执行器要求确认，拒绝后不会复制", async () => {
      await allowAllPaths();
      mockInvoke.mockImplementation(async (command: string) =>
        command === "inspect_file_operation" ? { status: "approve" } : null
      );
      const onBeforeExecute = vi.fn(async () => "rejected" as const);
      const [result] = await executeToolRequests(
        [
          {
            requestId: "nested-approval",
            toolId: registry.id,
            methodName: "copy_file",
            toolName: registry.name,
            rawBlock: "",
            args: { sourcePath: "C:/Source", targetPath: "C:/Target" },
          },
        ],
        {
          config: {
            enabled: true,
            mode: "auto",
            toolToggles: {},
            autoApproveTools: {},
            defaultToolEnabled: true,
            defaultAutoApprove: true,
            maxIterations: 5,
            timeout: 30000,
            parallelExecution: false,
            protocol: "vcp",
          },
          onBeforeExecute,
        }
      );
      expect(result.status).toBe("denied");
      expect(onBeforeExecute).toHaveBeenCalledOnce();
      expect(
        mockInvoke.mock.calls.some(([command]) => command === "copy_path_force")
      ).toBe(false);
    });

    it("无 path 参数时应返回 allow", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("some_method", {});
      expect(result.status).toBe("allow");
    });
  });

  // ==================== 超长路径安全截断 ====================

  describe("超长路径安全截断 (Path Error Truncation)", () => {
    /** 生成约 10KB 的伪正文文本 */
    function buildHugePayload(): string {
      return "这是一段被模型误塞进路径参数的正文内容。".repeat(300);
    }

    beforeEach(async () => {
      resetInvokeMock();
    });

    it("formatPathForError 对非字符串与空值应返回占位符", async () => {
      const { formatPathForError } = await import("../utils/security");
      expect(formatPathForError(undefined)).toBe("<空路径>");
      expect(formatPathForError(null)).toBe("<空路径>");
      expect(formatPathForError(123 as any)).toBe("<空路径>");
      expect(formatPathForError("   ")).toBe("<空路径>");
      expect(formatPathForError("\n\r\t")).toBe("<空路径>");
    });

    it("formatPathForError 应压缩换行符与连续空白为空格", async () => {
      const { formatPathForError } = await import("../utils/security");
      const formatted = formatPathForError("C:/a\nb\r\nc  d");
      expect(formatted).toBe("C:/a b c d");
      expect(formatted).not.toContain("\n");
    });

    it("formatPathForError 对 10KB 正文应截断并标注原始长度", async () => {
      const { formatPathForError } = await import("../utils/security");
      // 用递增序号保证每个片段唯一，便于断言"尾部内容未被回显"
      const hugePath = `C:/data/${Array.from(
        { length: 300 },
        (_, i) => `片段${i}-这是一段被模型误塞进路径参数的正文内容`
      ).join("。")}`;
      const formatted = formatPathForError(hugePath);
      expect(formatted.length).toBeLessThan(200);
      expect(formatted).toContain("已截断");
      expect(formatted).toContain(`原始内容长度: ${hugePath.length} 字符`);
      expect(formatted).toContain("疑似误将正文/数据传入路径参数");
      // 截断后的内容不应包含原始超长正文的尾部唯一片段
      expect(formatted).not.toContain("片段299");
    });

    it("白名单模式下超长路径被拦截时，报错应包含截断提示而非完整正文", async () => {
      await whitelistDirs(["C:/Safe"]);
      const hugePath = `C:/Unsafe/${buildHugePayload()}`;

      const result = await registry.checkSecurityPolicy("read_file", {
        path: hugePath,
      });
      expect(result.status).toBe("block");
      expect(result.message).toContain("安全沙箱拦截");
      expect(result.message).toContain("已截断");
      expect(result.message!.length).toBeLessThan(300);
      // 完整正文不应被回显
      expect(result.message).not.toContain(buildHugePayload().slice(-100));
    });

    it("相对路径被传入 10KB 正文时，报错应截断且不破坏排版", async () => {
      await whitelistDirs(["C:/Safe"]);
      const hugeRelativePath = buildHugePayload().replace(/。/g, "");

      const result = await registry.checkSecurityPolicy("read_file", {
        path: hugeRelativePath,
      });
      expect(result.status).toBe("block");
      expect(result.message).toContain("绝对路径");
      expect(result.message).toContain("已截断");
      expect(result.message).not.toContain("\n");
    });

    it("move/copy 双路径中任一超长路径都应被安全回显", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.checkSecurityPolicy("copy_file", {
        sourcePath: "C:/Safe/a.txt",
        targetPath: `C:/Unsafe/${buildHugePayload()}`,
      });
      expect(result.status).toBe("block");
      expect(result.message).toContain("已截断");
    });

    it("操作失败时 buildErrorResult 返回的 message 应有长度上限", async () => {
      await allowAllPaths();
      const uniqueMarker = "结尾唯一标识-ABCDEF";
      const hugeErrorText = `${buildHugePayload()}${uniqueMarker}`;
      mockInvoke.mockImplementation(async () => {
        throw new Error(hugeErrorText);
      });

      const result = await registry.read_file({ path: "C:/test/x.txt" });
      expect(result.success).toBe(false);
      expect(result.message.length).toBeLessThan(600);
      expect(result.message).toContain("已截断");
      expect(result.message).not.toContain(uniqueMarker);
    });
  });

  // ==================== copyFile / moveFile ====================

  describe("copyFile / moveFile", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("copyFile 应调用 copy_path_force 并成功返回", async () => {
      let invokedArgs: any = null;
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "copy_path_force") {
          invokedArgs = args;
          return null;
        }
        return null;
      });

      const result = await registry.copy_file({
        sourcePath: "C:/src/a.txt",
        targetPath: "C:/dst/a.txt",
        allowOverwrite: true,
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功复制");
      expect(invokedArgs).toMatchObject({
        sourcePath: "C:/src/a.txt",
        targetPath: "C:/dst/a.txt",
        overwrite: true,
      });
    });

    it("copyFile 失败时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "copy_path_force") throw new Error("目标已存在");
        return null;
      });

      const result = await registry.copy_file({
        sourcePath: "C:/src/a.txt",
        targetPath: "C:/dst/a.txt",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("目标已存在");
    });

    it("moveFile 应调用 move_path_force 并成功返回", async () => {
      let invokedArgs: any = null;
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "move_path_force") {
          invokedArgs = args;
          return null;
        }
        return null;
      });

      const result = await registry.move_file({
        sourcePath: "C:/src/old.txt",
        targetPath: "C:/src/new.txt",
      });
      expect(result.success).toBe(true);
      expect(result.message).toContain("成功移动");
      expect(invokedArgs.overwrite).toBe(false);
    });

    it("白名单模式下 copyFile 目标路径越界应被整体拦截", async () => {
      await whitelistDirs(["C:/Safe"]);
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "inspect_file_operation") return { status: "allow" };
        if (cmd === "copy_path_force") return null;
        return null;
      });

      const result = await registry.copy_file({
        sourcePath: "C:/Safe/a.txt",
        targetPath: "C:/Outside/b.txt",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("安全沙箱拦截");
    });

    it("白名单模式下 moveFile 源路径越界应被整体拦截", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.move_file({
        sourcePath: "C:/Outside/a.txt",
        targetPath: "C:/Safe/b.txt",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("安全沙箱拦截");
    });

    it("copy_file 元数据应注册为 agentCallable", () => {
      const metadata = registry.getMetadata();
      const names = metadata.methods.map((m) => m.name);
      expect(names).toContain("copy_file");
      expect(names).toContain("move_file");
      expect(names).toContain("get_file_info");
      expect(names).toContain("search_files");
    });
  });

  // ==================== getFileInfo / searchFiles ====================

  describe("getFileInfo / searchFiles", () => {
    beforeEach(async () => {
      resetInvokeMock();
      await allowAllPaths();
    });

    it("getFileInfo 应返回元数据", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 4096,
            isFile: true,
            isDir: false,
            modified: 1700000000,
            created: 1699000000,
          };
        return null;
      });

      const result = await registry.get_file_info({ path: "C:/test/a.txt" });
      expect(result.success).toBe(true);
      expect(result.data.metadata.size).toBe(4096);
      expect(result.data.metadata.isFile).toBe(true);
    });

    it("getFileInfo 路径不存在时应返回 success=false", async () => {
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata") throw new Error("路径不存在");
        return null;
      });

      const result = await registry.get_file_info({ path: "C:/missing.txt" });
      expect(result.success).toBe(false);
      expect(result.message).toContain("路径不存在");
    });

    it("searchFiles 应调用 search_files 并返回命中列表", async () => {
      let invokedArgs: any = null;
      mockInvoke.mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "search_files") {
          invokedArgs = args;
          return [
            {
              name: "app.log",
              relativePath: "logs/app.log",
              absolutePath: "C:/test/logs/app.log",
              isDir: false,
              size: 128,
            },
          ];
        }
        return null;
      });

      const result = await registry.search_files({
        directoryPath: "C:/test",
        pattern: "*.log",
      });
      expect(result.success).toBe(true);
      expect(result.data.hits).toHaveLength(1);
      expect(result.data.hits[0].relativePath).toBe("logs/app.log");
      expect(invokedArgs.pattern).toBe("*.log");
      expect(invokedArgs.recursive).toBe(true);
    });

    it("searchFiles 空 pattern 应返回失败", async () => {
      const result = await registry.search_files({
        directoryPath: "C:/test",
        pattern: "   ",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("搜索模式不能为空");
    });

    it("白名单模式下 searchFiles 目录越界应被拦截", async () => {
      await whitelistDirs(["C:/Safe"]);
      const result = await registry.search_files({
        directoryPath: "C:/Outside",
        pattern: "*.txt",
      });
      expect(result.success).toBe(false);
      expect(result.message).toContain("安全沙箱拦截");
    });
  });

  // ==================== getMetadata ====================

  describe("getMetadata", () => {
    it("应返回所有 agentCallable 方法", () => {
      const metadata = registry.getMetadata();
      const methodNames = metadata.methods.map((m) => m.name);
      expect(methodNames).toContain("read_file");
      expect(methodNames).toContain("write_file");
      expect(methodNames).toContain("append_file");
      expect(methodNames).toContain("delete_file");
      expect(methodNames).toContain("list_directory");
      expect(methodNames).toContain("apply_diff");
      expect(methodNames).toContain("create_directory");
      expect(methodNames).toContain("path_exists");
      expect(methodNames).toContain("copy_file");
      expect(methodNames).toContain("move_file");
      expect(methodNames).toContain("get_file_info");
      expect(methodNames).toContain("search_files");
    });

    it("所有方法应标记为 agentCallable", () => {
      const metadata = registry.getMetadata();
      for (const method of metadata.methods) {
        expect(method.agentCallable).toBe(true);
      }
    });
  });

  // ==================== 工具调用系统集成 ====================

  describe("工具调用系统集成 (Tool Calling Integration)", () => {
    const defaultToolConfig = {
      enabled: true,
      mode: "auto" as const,
      toolToggles: {},
      autoApproveTools: { "aio-file-operator": true },
      autoApproveMethods: {},
      methodToggles: {},
      defaultToolEnabled: true,
      defaultAutoApprove: true,
      maxIterations: 5,
      timeout: 30000,
      parallelExecution: false,
      protocol: "vcp" as const,
    };

    beforeEach(async () => {
      resetInvokeMock();
    });

    it("执行器将本地媒体引用独立回传，文本结果保留文件信息", async () => {
      await allowAllPaths();
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return { size: 3, isFile: true, isDir: false };
        if (cmd === "read_file_binary") return [1, 2, 3];
        return null;
      });
      const [result] = await executeToolRequests(
        [
          {
            requestId: "media-read",
            toolId: "aio-file-operator",
            methodName: "read_file",
            toolName: "本地文件操作器",
            rawBlock: "",
            args: { path: "C:/test/photo.png" },
          },
        ],
        { config: defaultToolConfig }
      );
      expect(result.status).toBe("success");
      expect(result.localMedia).toMatchObject([
        {
          path: "C:/test/photo.png",
          type: "image",
          mimeType: "image/png",
          size: 3,
        },
      ]);
      expect(result.result).toContain("C:/test/photo.png");
      expect(result.result).toContain("image/png");
      expect(result.result).toContain("3 B");
    });

    it("白名单模式 + 路径不在白名单 → executor 拦截并返回 denied", async () => {
      await whitelistDirs(["C:/Safe"]);

      const requests: ParsedToolRequest[] = [
        {
          requestId: "req-block-1",
          toolId: "aio-file-operator",
          methodName: "read_file",
          toolName: "本地文件操作器",
          rawBlock: "",
          args: {
            path: "C:/Unsafe/file.txt",
          },
        },
      ];

      const results = await executeToolRequests(requests, {
        config: defaultToolConfig,
      });

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("denied");
      expect(results[0].result).toContain("安全沙箱拦截");
    });

    it("白名单模式 + 路径在白名单 → executor 正常放行并执行成功", async () => {
      await whitelistDirs(["C:/Safe"]);
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "get_file_metadata")
          return {
            size: 100,
            isFile: true,
            isDir: false,
            modified: null,
            created: null,
          };
        if (cmd === "read_text_file_force")
          return '  # safe content\r\npath="C:\\Safe"\r\n';
        return null;
      });

      const requests: ParsedToolRequest[] = [
        {
          requestId: "req-allow-1",
          toolId: "aio-file-operator",
          methodName: "read_file",
          toolName: "本地文件操作器",
          rawBlock: "",
          args: {
            path: "C:/Safe/file.txt",
          },
        },
      ];

      const results = await executeToolRequests(requests, {
        config: defaultToolConfig,
      });

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("success");
      expect(results[0].result).toContain("C:/Safe/file.txt");
      expect(
        results[0].result.endsWith('  # safe content\r\npath="C:\\Safe"\r\n')
      ).toBe(true);
    });

    it("黑名单模式 + 路径匹配死区 → executor 拦截并返回 denied", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Secret", type: "block" }],
      });

      const requests: ParsedToolRequest[] = [
        {
          requestId: "req-block-2",
          toolId: "aio-file-operator",
          methodName: "read_file",
          toolName: "本地文件操作器",
          rawBlock: "",
          args: {
            path: "C:/Secret/data.txt",
          },
        },
      ];

      const results = await executeToolRequests(requests, {
        config: defaultToolConfig,
      });

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("denied");
      expect(results[0].result).toContain("死区");
    });

    it("黑名单模式 + 路径匹配审批区 → executor 触发审批流程 (拒绝时返回 denied)", async () => {
      await actions.setConfig({
        sandboxMode: "blacklist",
        blackListRules: [{ id: "1", path: "C:/Risky", type: "approve" }],
      });

      const requests: ParsedToolRequest[] = [
        {
          requestId: "req-approve-1",
          toolId: "aio-file-operator",
          methodName: "read_file",
          toolName: "本地文件操作器",
          rawBlock: "",
          args: {
            path: "C:/Risky/data.txt",
          },
        },
      ];

      const results = await executeToolRequests(requests, {
        config: {
          ...defaultToolConfig,
          mode: "manual", // 强制手动审批模式
        },
        onBeforeExecute: async () => "rejected" as const, // 模拟用户拒绝
      });

      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("denied");
      expect(results[0].result).toContain("被拒绝：用户未授权");
    });
  });
});
