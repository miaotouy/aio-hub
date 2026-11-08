// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { FileOperatorSettingsSnapshot } from "@/shared/file-operator/settings";
import type { AioFileOperatorConfig } from "../types";
const state = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  errors: vi.fn(),
}));
vi.mock("@/services/file-operator-settings-client", () => ({
  fileOperatorSettingsClient: {
    read: state.read,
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
