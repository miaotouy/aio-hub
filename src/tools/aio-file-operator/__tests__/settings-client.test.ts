// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope } from "vue";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { FileOperatorSettingsSnapshot } from "@/shared/file-operator/settings";
import type { AioFileOperatorConfig } from "../types";
const state = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  readAudit: vi.fn(),
  clearAudit: vi.fn(),
  errors: vi.fn(),
}));
vi.mock("@/services/file-operator-settings-client", () => ({
  fileOperatorSettingsClient: {
    read: state.read,
    readAudit: state.readAudit,
    clearAudit: state.clearAudit,
    save: state.save,
    defaultDirectories: vi.fn(),
    clearSecurityAudit: vi.fn(),
  },
}));
vi.mock("../actions", () => ({
  subscribeOperationLogs: () => () => {},
  getOperationLogs: async () => [],
  clearLogs: async () => {},
}));
vi.mock("@/tools/vcp-connector/stores/vcpDistributedStore", () => ({
  useVcpDistributedStore: () => ({
    exposedTools: [],
    pendingExposedTools: [],
    status: "disconnected",
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: state.errors }),
}));
import { useFileOperator } from "../composables/useFileOperator";
let scope: ReturnType<typeof effectScope> | undefined;
beforeEach(() => {
  state.readAudit.mockResolvedValue({ entries: [], revision: "audit" });
  state.clearAudit.mockResolvedValue(null);
});
afterEach(() => {
  scope?.stop();
  vi.clearAllMocks();
});
function snapshot(revision = "one", size = 10): FileOperatorSettingsSnapshot {
  return {
    revision,
    workspace: "C:/app/workspace",
    config: {
      allowedDirectories: ["C:/app/workspace"],
      blackListRules: [],
      sandboxMode: "whitelist",
      maxFileSize: size,
      enableAuditLog: true,
      overwritePolicy: "follow",
    },
    securityAudit: [],
    auditRevision: "audit",
  };
}
function ui() {
  scope = effectScope();
  return scope.run(() => useFileOperator())!;
}

it("keeps the edited draft and its configuration version when audit refresh observes another window's update", async () => {
  let current = snapshot();
  state.read.mockImplementation(async () => structuredClone(current));
  state.save.mockImplementation(
    async (command: {
      expectedRevision: string;
      config: AioFileOperatorConfig;
    }) => {
      if (command.expectedRevision !== current.revision)
        throw Error("配置已在其他窗口更新，请重新加载");
      // Another window commits immediately after this save, before its observer read.
      current = snapshot("external", 999);
      return { revision: "our-save" };
    }
  );
  const owner = ui();
  await owner.loadConfig();
  owner.config.value.maxFileSize = 20;
  expect(await owner.saveConfig()).toBe(true);
  await owner.refreshLogs();
  owner.config.value.maxFileSize = 30;
  expect(await owner.saveConfig()).toBe(false);
  expect(state.save.mock.calls[1][0].expectedRevision).toBe("our-save");
  expect(owner.config.value.maxFileSize).toBe(30);
  expect(owner.settingsError.value).toContain("其他窗口");
  expect(current.config.maxFileSize).toBe(999);
});
it("serializes rapid edits using immutable submitted drafts and advances only its own acknowledged versions", async () => {
  let current = snapshot();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.read.mockImplementation(async () => structuredClone(current));
  let count = 0;
  state.save.mockImplementation(
    async (command: {
      expectedRevision: string;
      config: AioFileOperatorConfig;
    }) => {
      if (++count === 1) await held;
      expect(command.expectedRevision).toBe(current.revision);
      current = {
        ...current,
        config: structuredClone(command.config),
        revision: "saved-" + count,
      };
      return { revision: current.revision };
    }
  );
  const owner = ui();
  await owner.loadConfig();
  owner.config.value.maxFileSize = 20;
  const first = owner.saveConfig();
  owner.config.value.maxFileSize = 30;
  const second = owner.saveConfig();
  owner.config.value.maxFileSize = 40;
  release();
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(
    state.save.mock.calls.map(([command]) => command.config.maxFileSize)
  ).toEqual([20, 30]);
  expect(current.config.maxFileSize).toBe(30);
  expect(owner.config.value.maxFileSize).toBe(40);
});

// Protects the observed-audit clearing contract and separates audit refresh from unsaved configuration.
it("preserves displayed rows and configuration drafts on clear conflict, then clears the refreshed revision", async () => {
  const saved = snapshot();
  const entry = {
    timestamp: 1,
    method: "读取文件",
    params: { 路径: "C:/notes.txt" },
    result: { success: true, message: "操作已完成" },
  };
  state.read.mockResolvedValue(saved);
  state.readAudit.mockResolvedValue({
    entries: [entry],
    revision: "audit-one",
  });
  const view = ui();
  await view.loadConfig();
  view.config.value.maxFileSize = 99;
  state.clearAudit.mockRejectedValueOnce(
    Error("文件日志已有更新，请刷新后确认清空")
  );
  await view.clearLogs();
  expect(view.logs.value).toEqual([entry]);
  expect(view.auditError.value).toContain("文件日志已有更新");
  expect(view.config.value.maxFileSize).toBe(99);
  state.readAudit.mockResolvedValue({
    entries: [entry],
    revision: "audit-two",
  });
  await view.refreshLogs();
  state.readAudit.mockResolvedValue({ entries: [], revision: "empty" });
  await view.clearLogs();
  expect(state.clearAudit).toHaveBeenLastCalledWith({
    operationId: expect.any(String),
    expectedAuditRevision: "audit-two",
  });
  expect(view.logs.value).toEqual([]);
  expect(view.auditError.value).toBe("");
  state.save.mockResolvedValue({ revision: "saved" });
  await view.saveConfig();
  expect(state.save).toHaveBeenLastCalledWith({
    operationId: expect.any(String),
    expectedRevision: "one",
    config: expect.objectContaining({ maxFileSize: 99 }),
  });
});
