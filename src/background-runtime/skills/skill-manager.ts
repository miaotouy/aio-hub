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

import { SkillSettingsRepository } from "../../backend/skills/settings";
import type { SkillManagerConfig } from "../../shared/runtime/skill-settings";
import { createModuleLogger } from "../../backend/logging";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { skillInstruction } from "./skill-agent";
import {
  applicationDomainPath,
  relativeApplicationPath,
} from "../host/application-files";
import { absoluteFilePath as filePath } from "../host/application-files";
import {
  component,
  copySkillTree,
  frontmatter,
  listSkillRoots,
  parseSkill,
  readSkillText,
  rewriteSkill,
  skillName,
  skillPath,
} from "./skill-files";
import { SkillPackages } from "./skill-packages";
import {
  readSkillEnvironment,
  serializeSkillEnvironment,
} from "./skill-environment";
import { ToolRuntimeError } from "../../backend/tools/types";
import { ProcessExecutionService } from "../host/process-execution";
import { migrateScriptEngines } from "../../shared/runtime/process-settings";
import type { ToolArguments } from "../../shared/runtime/tools";
import { executeSkillScript } from "./skill-runtime";
import {
  runCapturedProcess,
  type CapturedProcess,
  type ProcessOutput,
} from "../host/process-runner";
import type {
  AvailableSkillInfo,
  BundleMetadata,
  ExternalScanPath,
  SkillManifest,
} from "../../shared/skills/types";
export interface SkillHost {
  root: string;
  builtinRoot: string | (() => Promise<string>);
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  run?: CapturedProcess;
  processExecution?: ProcessExecutionService;
  processSettings?(): Promise<ToolArguments>;
  platform?: NodeJS.Platform;
  home?: string;
  settingsChanged?(): void;
}
interface Installation {
  source: string;
  name: string;
  replace?: boolean;
  builtin?: boolean;
  version?: string;
}
interface Change {
  relative: string;
  staged?: string;
  resourceRoot?: string;
  createOnly?: boolean;
  atomicFile?: boolean;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value || value.includes("\0"))
    throw new Error("需要有效的技能参数");
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("技能参数格式无效");
  return value as Record<string, unknown>;
}
const logger = createModuleLogger("backend/skills");
export class SkillManager {
  private readonly execution: ProcessExecutionService;
  readonly settings: SkillSettingsRepository;
  private queue = Promise.resolve<unknown>(undefined);
  private pendingOperations = 0;
  private controller = new AbortController();
  private processes = new Set<Promise<ProcessOutput>>();
  private packages: SkillPackages;
  private operationSignal?: AbortSignal;
  private runProcess: CapturedProcess = (executable, args, options) => {
    const task = (this.host.run ?? runCapturedProcess)(executable, args, {
      ...options,
      signal: AbortSignal.any([
        this.operationSignal ?? this.controller.signal,
        ...(options.signal ? [options.signal] : []),
      ]),
    });
    this.processes.add(task);
    void task.then(
      () => this.processes.delete(task),
      () => this.processes.delete(task)
    );
    return task;
  };
  constructor(private host: SkillHost) {
    this.execution =
      host.processExecution ?? new ProcessExecutionService(host.platform);
    this.settings = new SkillSettingsRepository(
      host.root,
      host.settingsChanged
    );
    const operationSignal = () =>
      this.operationSignal ?? this.controller.signal;
    this.packages = new SkillPackages({
      root: host.root,
      fetch: host.fetch ?? fetch,
      run: this.runProcess,
      get signal() {
        return operationSignal();
      },
    });
  }
  get hasRunningProcesses() {
    return this.processes.size > 0;
  }
  get hasPendingOperations() {
    return this.pendingOperations > 0;
  }
  async shutdown() {
    this.controller.abort();
    await Promise.allSettled([this.queue, ...this.processes]);
    await this.settings.shutdown();
    await this.packages.dispose();
  }
  run(
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<unknown> {
    return this.enqueue(() => this.dispatch(name, args), signal);
  }
  /** Refresh installed managed copies before exposing the service to callers. */
  async updateInstalledBuiltins(): Promise<void> {
    try {
      await this.enqueue(async () => {
        const { config } = await this.settings.read(this.operationSignal);
        if (!Object.keys(config.builtinInstallRecords).length) return;
        for (const template of await this.builtinList()) {
          const installed = config.builtinInstallRecords[template.id];
          if (!installed || installed.version === template.version) continue;
          try {
            const current = await parseSkill(
              await this.target("skills/" + skillName(template.id)),
              "user"
            );
            if (
              !current ||
              current.name !== template.id ||
              current.metadata?.installedFrom !== "builtin"
            )
              continue;
            await this.installSingle(
              await skillPath(await this.builtinRoot(), template.id),
              template.id,
              true,
              true
            );
          } catch (error) {
            logger.error("内置技能更新失败，将在下次启动重试", {
              skillId: template.id,
              error,
            });
          }
        }
      });
    } catch (error) {
      logger.error("内置技能版本检查失败，将在下次启动重试", error);
    }
  }
  private enqueue<T>(
    action: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (this.controller.signal.aborted)
      return Promise.reject(new Error("技能服务正在退出"));
    if (this.pendingOperations >= 256)
      return Promise.reject(new Error("技能操作较多，请稍后重试"));
    this.pendingOperations++;
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        this.controller.signal.throwIfAborted();
        signal?.throwIfAborted();
        this.operationSignal = AbortSignal.any([
          this.controller.signal,
          ...(signal ? [signal] : []),
        ]);
        try {
          return await action();
        } finally {
          this.operationSignal = undefined;
        }
      });
    this.queue = task;
    void task.then(
      () => this.pendingOperations--,
      () => this.pendingOperations--
    );
    return task;
  }
  private target(relative: string) {
    return applicationDomainPath(this.host.root, relative);
  }
  private async bundles(): Promise<BundleMetadata[]> {
    const directory = await this.target("skills/_bundles");
    const entries = await fs
      .readdir(directory, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    const result: BundleMetadata[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const data = JSON.parse(
        await readSkillText(await this.target("skills/_bundles/" + entry.name))
      );
      if (
        !data ||
        component(data.name) + ".json" !== entry.name ||
        !Array.isArray(data.skillIds) ||
        typeof data.version !== "string"
      )
        throw new Error("技能集合记录损坏，请恢复备份: " + entry.name);
      data.skillIds.forEach(skillName);
      result.push(data as BundleMetadata);
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }
  private async externalPaths(): Promise<ExternalScanPath[]> {
    try {
      const config = JSON.parse(
        await readSkillText(await this.target("skill-manager/config.json"))
      );
      return config?.externalScanEnabled === true &&
        Array.isArray(config.externalScanPaths)
        ? config.externalScanPaths
        : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private async all(external?: unknown): Promise<SkillManifest[]> {
    const mapping = new Map<string, string>();
    for (const bundle of await this.bundles())
      for (const id of bundle.skillIds) mapping.set(id, bundle.name);
    const result: SkillManifest[] = [];
    const scan = async (base: string, source: string) => {
      for (const directory of await listSkillRoots(
        base,
        source.startsWith("external:")
      )) {
        const manifest = await parseSkill(
          directory,
          source === "user" && mapping.has(path.basename(directory))
            ? "bundle:" + mapping.get(path.basename(directory))
            : source
        );
        if (manifest) result.push(manifest);
      }
    };
    await scan(await this.target("skills"), "user");
    const paths = external ?? (await this.externalPaths());
    if (!Array.isArray(paths)) throw new Error("外部技能路径配置格式无效");
    for (const item of paths) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Partial<ExternalScanPath>;
      if (entry.enabled !== true || !entry.path || !entry.id) continue;
      const base = filePath(entry.path);
      // Only explicitly enabled paths are visited. Hidden provider/system directories remain opt-in.
      await scan(
        await fs.realpath(base).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return base;
          throw error;
        }),
        "external:" + entry.id
      );
    }
    return result;
  }
  private async manifest(value: unknown): Promise<SkillManifest> {
    const id = skillName(value);
    const manifest = (await this.all()).find((item) => item.name === id);
    if (!manifest) throw new Error("未找到技能: " + id);
    return manifest;
  }
  /** Discovery reads do not wait behind a running script. Invocation rechecks saved policy. */
  async agentCatalog(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { config } = await this.settings.read(signal);
    const unique = new Map<string, SkillManifest>();
    if (config.enabled)
      for (const manifest of await this.all(
        config.externalScanEnabled ? config.externalScanPaths : []
      ))
        if (!unique.has(manifest.name)) unique.set(manifest.name, manifest);
    // Match management identity resolution: local roots precede configured external roots.
    const manifests = [...unique.values()].filter(
      (manifest) =>
        !config.disabledSkillIds.includes(manifest.name) &&
        !(
          manifest.source.startsWith("bundle:") &&
          config.disabledBundleIds.includes(manifest.source.slice(7))
        )
    );
    signal?.throwIfAborted();
    return { config, manifests };
  }
  agentInvoke(
    method: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    return this.enqueue(async () => {
      const { manifests } = await this.agentCatalog(this.operationSignal);
      const id = skillName(args.skill_id);
      const manifest = manifests.find((item) => item.name === id);
      if (!manifest)
        throw new ToolRuntimeError(
          "SKILL_DISABLED",
          "技能已停用或已移除，请刷新工具目录"
        );
      if (method === "skill_get")
        return skillInstruction(
          manifest,
          await this.processSettings(),
          this.host.platform ?? process.platform
        );
      const index = new Set([
        "SKILL.md",
        ...manifest.files.map((file) => file.relativePath),
      ]);
      if (method === "skill_read_file") {
        const relative = relativeApplicationPath(
          text(args.path).replace(/\\/g, "/")
        );
        if (!index.has(relative))
          throw new ToolRuntimeError(
            "SKILL_RESOURCE_UNAVAILABLE",
            "请选择技能资源索引中的文件"
          );
        return readSkillText(await skillPath(manifest.basePath, relative));
      }
      if (method === "skill_list_dir") {
        const directory =
          args.sub_dir === undefined || args.sub_dir === ""
            ? ""
            : relativeApplicationPath(text(args.sub_dir).replace(/\\/g, "/"));
        const prefix = directory ? directory + "/" : "";
        const entries = [
          ...new Set(
            [...index]
              .filter((file) => file.startsWith(prefix))
              .map((file) => file.slice(prefix.length).split("/")[0])
          ),
        ].sort();
        if (directory && !entries.length)
          throw new ToolRuntimeError(
            "SKILL_RESOURCE_UNAVAILABLE",
            "请选择技能资源索引中的目录"
          );
        return entries.length
          ? entries.map((entry) => "- " + entry).join("\n")
          : "目录为空";
      }
      if (method === "skill_run_script") {
        const scriptName = relativeApplicationPath(
          text(args.script_name).replace(/\\/g, "/")
        );
        if (
          !manifest.scripts.some(
            (script) => script.relativePath === "scripts/" + scriptName
          )
        )
          throw new ToolRuntimeError(
            "SKILL_RESOURCE_UNAVAILABLE",
            "请选择技能资源索引中的脚本"
          );
        const result = await this.executeScript(manifest, {
          scriptName,
          args: args.args ?? "",
        });
        if (!result.success) {
          const diagnostic = (
            result.stderr.trim() || result.stdout.trim()
          ).slice(0, 4000);
          throw new ToolRuntimeError(
            "SKILL_SCRIPT_FAILED",
            `脚本执行失败（退出码 ${result.exitCode}）${diagnostic ? "\n" + diagnostic : ""}`,
            {
              exitCode: result.exitCode,
              stderr: result.stderr,
              stdout: result.stdout,
            }
          );
        }
        return result.stdout || "脚本执行完成（无输出）";
      }
      throw new ToolRuntimeError("METHOD_NOT_ALLOWED", "技能方法未开放调用");
    }, signal);
  }
  agentWrite(
    method: "skill_create" | "skill_update",
    id: string,
    relative: string,
    content: string,
    signal?: AbortSignal
  ) {
    return this.enqueue(async () => {
      const { config, manifests } = await this.agentCatalog(
        this.operationSignal
      );
      if (!config.enabled)
        throw new ToolRuntimeError("SKILL_DISABLED", "请先启用技能系统");
      const name = skillName(id);
      const file = relativeApplicationPath(relative);
      if (
        file !== "SKILL.md" &&
        !/^references\/(?:[a-zA-Z0-9_ -]+\/)*[a-zA-Z0-9_. -]+\.(?:md|txt)$/i.test(
          file
        )
      )
        throw new ToolRuntimeError(
          "SKILL_WRITE_FORBIDDEN",
          "仅可写入 SKILL.md 或 references/ 下的 Markdown、文本文件"
        );
      if (file === "SKILL.md" && frontmatter(content).data.name !== name)
        throw new ToolRuntimeError(
          "SKILL_WRITE_FORBIDDEN",
          "SKILL.md 的 name 必须与技能名称一致"
        );
      if (method === "skill_create") {
        if (file !== "SKILL.md")
          throw new ToolRuntimeError(
            "SKILL_WRITE_FORBIDDEN",
            "创建时请先提供 SKILL.md"
          );
        const known = await this.all(
          config.externalScanEnabled ? config.externalScanPaths : []
        );
        if (
          known.some(
            (manifest) => manifest.name.toLowerCase() === name.toLowerCase()
          )
        )
          throw new ToolRuntimeError(
            "SKILL_EXISTS",
            "已有同名技能，请更换名称"
          );
        const workspace = await this.target(
          "work/skill-install/" + randomUUID()
        );
        await fs.mkdir(workspace, { recursive: true });
        try {
          await fs.writeFile(path.join(workspace, "SKILL.md"), content, {
            encoding: "utf8",
            flag: "wx",
          });
          this.operationSignal?.throwIfAborted();
          await this.transaction([{ source: workspace, name }]);
        } finally {
          await fs
            .rm(workspace, { recursive: true, force: true })
            .catch((error) => logger.warn("技能临时目录清理失败", error));
        }
        return;
      }
      const manifest = manifests.find((item) => item.name === name);
      if (!manifest || manifest.source !== "user")
        throw new ToolRuntimeError(
          "SKILL_WRITE_FORBIDDEN",
          "仅可修改已绑定且独立安装的用户技能"
        );
      await this.resourceTransaction(manifest, file, content, (settings) => {
        const record = settings.builtinInstallRecords[name];
        if (record) record.userModified = true;
      });
    }, signal);
  }
  private async own(value: unknown): Promise<SkillManifest> {
    const manifest = await this.manifest(value);
    if (manifest.source !== "user")
      throw new Error(
        "此操作仅支持独立安装的用户技能；集合技能请通过集合包管理"
      );
    if (
      path.relative(
        await this.target("skills/" + manifest.name),
        manifest.basePath
      )
    )
      throw new Error("技能名称与安装目录不一致，请重新安装");
    return manifest;
  }
  private async findSingle(value: string): Promise<string> {
    const prepared = await this.packages.detect(value);
    if (prepared.packageInfo.packageType !== "single")
      throw new Error("检测到技能集合，请选择需要安装的技能");
    if (await parseSkill(prepared.tempPath, "preview"))
      return prepared.tempPath;
    return skillPath(prepared.tempPath, prepared.packageInfo.skills[0].id);
  }
  /** Stage every replacement and ownership record, then rename with rollback on failure. */
  private async transaction(
    install: Installation[],
    remove: string[] = [],
    bundle?: BundleMetadata,
    rename?: { from: string; to: string },
    removeBundle?: string
  ) {
    const relative = "work/skill-install/" + randomUUID();
    const workspace = await this.target(relative);
    await fs.mkdir(workspace, { recursive: true });
    const changes: Change[] = [];
    try {
      const selected = new Set<string>();
      const existing = await listSkillRoots(await this.target("skills"));
      for (const [index, item] of install.entries()) {
        const id = skillName(item.name),
          key = id.toLowerCase();
        if (selected.has(key))
          throw new Error("技能包中存在重复的技能名称: " + id);
        selected.add(key);
        const alias = existing.find(
          (folder) => path.basename(folder).toLowerCase() === key
        );
        if (alias && (path.basename(alias) !== id || !item.replace))
          throw new Error("技能已安装，请更换名称或先卸载: " + id);
        const target = await this.target("skills/" + id);
        if (!item.replace && (await fs.lstat(target).catch(() => undefined)))
          throw new Error("技能已安装: " + id);
        const staged = path.join(workspace, "new-" + index);
        await copySkillTree(item.source, staged);
        const filename = path.join(staged, "SKILL.md");
        await fs.writeFile(
          filename,
          rewriteSkill(
            await readSkillText(filename, 2 * 1024 ** 2),
            id,
            item.builtin
          ),
          "utf8"
        );
        const copied = await parseSkill(staged, "user");
        item.version = copied?.metadata?.version ?? "1.0.0";
        if (!copied) throw new Error("复制后的技能校验失败: " + id);
        changes.push({ relative: "skills/" + id, staged });
      }
      for (const id of remove)
        changes.push({ relative: "skills/" + skillName(id) });
      const replaced = new Set([
        ...install.map((item) => item.name),
        ...remove,
      ]);
      const oldBundles = await this.bundles();
      for (const [index, old] of oldBundles.entries()) {
        if (bundle?.name === old.name) continue;
        const ids = old.skillIds.filter((id) => !replaced.has(id));
        if (ids.length === old.skillIds.length) continue;
        const staged = ids.length
          ? path.join(workspace, "metadata-old-" + index)
          : undefined;
        if (staged)
          await fs.writeFile(
            staged,
            JSON.stringify({ ...old, skillIds: ids }, null, 2),
            "utf8"
          );
        changes.push({
          relative: "skills/_bundles/" + component(old.name) + ".json",
          staged,
        });
      }
      if (bundle) {
        const prior = oldBundles.find((old) => old.name === bundle.name);
        const removed = new Set(remove);
        bundle.skillIds = [
          ...new Set([
            ...(prior?.skillIds ?? []).filter((id) => !removed.has(id)),
            ...bundle.skillIds,
          ]),
        ];
        const staged = path.join(workspace, "metadata-new");
        await fs.writeFile(staged, JSON.stringify(bundle, null, 2), "utf8");
        changes.push({
          relative: "skills/_bundles/" + component(bundle.name) + ".json",
          staged,
        });
      }
      if (
        removeBundle &&
        !changes.some(
          (c) => c.relative === "skills/_bundles/" + removeBundle + ".json"
        )
      )
        changes.push({
          relative: "skills/_bundles/" + component(removeBundle) + ".json",
        });
      await this.settings.transact(
        async (config) => {
          const renamedEnv = rename
            ? config.skillEnvVars[rename.from]
            : undefined;
          const wasDisabled = rename
            ? config.disabledSkillIds.includes(rename.from)
            : false;
          config.disabledSkillIds = config.disabledSkillIds.filter(
            (id) => !remove.includes(id)
          );
          for (const id of remove) {
            delete config.skillEnvVars[id];
            delete config.builtinInstallRecords[id];
          }
          if (rename) {
            if (wasDisabled && !config.disabledSkillIds.includes(rename.to))
              config.disabledSkillIds.push(rename.to);
            if (renamedEnv) config.skillEnvVars[rename.to] = renamedEnv;
          }
          for (const [index, item] of install.entries()) {
            if (item.builtin && item.replace) {
              const previous = await skillPath(
                await this.target("skills/" + item.name),
                ".env"
              );
              const info = await fs
                .lstat(previous)
                .catch((error: NodeJS.ErrnoException) => {
                  if (error.code === "ENOENT") return undefined;
                  throw error;
                });
              const staged = path.join(workspace, "new-" + index);
              if (info) {
                if (!info.isFile()) throw new Error("技能 .env 需要为普通文件");
                await fs.copyFile(previous, path.join(staged, ".env"));
              } else if (
                Object.keys(config.skillEnvVars[item.name] ?? {}).length
              ) {
                const example = await readSkillEnvironment({
                  basePath: staged,
                });
                await fs.writeFile(
                  path.join(staged, ".env"),
                  serializeSkillEnvironment(
                    config.skillEnvVars[item.name],
                    example.example.definitions
                  ),
                  { encoding: "utf8", mode: 0o600 }
                );
                delete config.skillEnvVars[item.name];
              }
            }
            if (item.builtin)
              config.builtinInstallRecords[item.name] = {
                version: item.version!,
                installedAt: new Date().toISOString(),
                userModified: false,
              };
            else delete config.builtinInstallRecords[item.name];
          }
          const dropped = oldBundles
            .filter(
              (old) =>
                old.name !== bundle?.name &&
                old.skillIds.length > 0 &&
                old.skillIds.every((id) => replaced.has(id))
            )
            .map((old) => old.name);
          if (removeBundle) dropped.push(removeBundle);
          config.disabledBundleIds = config.disabledBundleIds.filter(
            (id) => !dropped.includes(id)
          );
        },
        async (prepared) => {
          if (prepared)
            changes.push({
              relative: prepared.relative,
              atomicFile: true,
              staged: await this.stage(
                workspace,
                "configuration",
                prepared.content
              ),
            });
          await this.applyChanges(workspace, changes);
        }
      );
    } finally {
      // Failed rollback retains its recovery workspace; cleanup never changes an accepted result.
      if (!this.recoveryWorkspaces.has(workspace))
        await fs
          .rm(workspace, { recursive: true, force: true })
          .catch((error) => logger.warn("技能临时目录清理失败", error));
    }
  }
  private recoveryWorkspaces = new Set<string>();
  private destination(change: Change) {
    return change.resourceRoot
      ? skillPath(change.resourceRoot, change.relative)
      : this.target(change.relative);
  }
  private async stage(workspace: string, name: string, content: string) {
    const staged = path.join(workspace, name);
    await fs.writeFile(staged, content, "utf8");
    return staged;
  }
  private async replaceFile(
    staged: string,
    destination: string,
    createOnly = false
  ) {
    const temporary = destination + "." + randomUUID() + ".tmp";
    try {
      await fs.copyFile(staged, temporary, 1 /* COPYFILE_EXCL */);
      if (createOnly) await fs.link(temporary, destination);
      else await fs.rename(temporary, destination);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
  private async applyChanges(workspace: string, changes: Change[]) {
    const applied: { change: Change; backup?: string; inserted: boolean }[] =
      [];
    try {
      for (const [index, change] of changes.entries()) {
        const destination = await this.destination(change);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        const exists = await fs
          .lstat(destination)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
        if (change.createOnly && exists)
          throw new Error("环境变量文件已创建，请重新加载后重试");
        const backup = exists
          ? path.join(workspace, "old-" + index)
          : undefined;
        if (backup) {
          if (change.atomicFile) await fs.copyFile(destination, backup);
          else await fs.rename(destination, backup);
        }
        const state = { change, backup, inserted: false };
        applied.push(state);
        if (change.staged) {
          // Exclusive creation protects an existing empty .env too, including external writers.
          if (change.atomicFile || change.createOnly)
            await this.replaceFile(
              change.staged,
              destination,
              change.createOnly
            );
          else await fs.rename(change.staged, destination);
          state.inserted = true;
        }
      }
    } catch (error) {
      let failed = false;
      for (const state of applied.reverse())
        try {
          const destination = await this.destination(state.change);
          if (state.change.atomicFile && state.backup)
            await this.replaceFile(state.backup, destination);
          else {
            if (state.inserted)
              await fs.rm(destination, { recursive: true, force: true });
            if (state.backup) await fs.rename(state.backup, destination);
          }
        } catch {
          failed = true;
        }
      if (failed) {
        this.recoveryWorkspaces.add(workspace);
        throw Object.assign(
          new Error("技能操作恢复未完成，请保留恢复目录并重试: " + workspace),
          { cause: error }
        );
      }
      throw error;
    }
  }
  private async resourceTransaction(
    manifest: SkillManifest,
    relative: string,
    content: string | ((config: SkillManagerConfig) => Promise<string | null>),
    mutate: (config: SkillManagerConfig) => void,
    createOnly = false
  ) {
    const workspace = await this.target("work/skill-install/" + randomUUID());
    await fs.mkdir(workspace, { recursive: true });
    try {
      let resolved: string | null = null;
      await this.settings.transact(
        async (config) => {
          resolved =
            typeof content === "string" ? content : await content(config);
          if (resolved !== null) {
            if (Buffer.byteLength(resolved) > 8 * 1024 ** 2)
              throw new Error("技能文本超出大小上限");
            mutate(config);
          }
        },
        async (prepared) => {
          if (resolved === null) return;
          const changes: Change[] = [
            {
              relative,
              resourceRoot: manifest.basePath,
              atomicFile: true,
              createOnly,
              staged: await this.stage(workspace, "resource", resolved),
            },
          ];
          if (prepared)
            changes.push({
              relative: prepared.relative,
              atomicFile: true,
              staged: await this.stage(
                workspace,
                "configuration",
                prepared.content
              ),
            });
          await this.applyChanges(workspace, changes);
        }
      );
      return resolved !== null;
    } finally {
      if (!this.recoveryWorkspaces.has(workspace))
        await fs
          .rm(workspace, { recursive: true, force: true })
          .catch((error) => logger.warn("技能临时目录清理失败", error));
    }
  }
  private async migrateEnvironment(manifest: SkillManifest) {
    return await this.resourceTransaction(
      manifest,
      ".env",
      async (config) => {
        const previous = config.skillEnvVars[manifest.name];
        if (!previous || !Object.keys(previous).length) return null;
        const environment = await readSkillEnvironment(manifest);
        if (environment.exists) return null;
        return serializeSkillEnvironment(
          previous,
          environment.example.definitions
        );
      },
      (config) => {
        delete config.skillEnvVars[manifest.name];
      },
      true
    );
  }
  private async writeEnvironment(
    manifest: SkillManifest,
    args: Record<string, unknown>,
    mode: string
  ) {
    let addedKeys: string[] = [];
    await this.resourceTransaction(
      manifest,
      ".env",
      async () => {
        const current = await readSkillEnvironment(manifest);
        if (args.expectedRevision !== current.revision)
          throw new ToolRuntimeError(
            "SKILL_ENV_CONFLICT",
            "环境变量已更新，当前编辑已保留，请重新加载后再保存"
          );
        let variables = current.variables;
        if (mode === "save_skill_environment")
          variables = record(args.variables) as Record<string, string>;
        else {
          variables = { ...variables };
          for (const def of current.example.definitions) {
            if (!(def.key in variables)) addedKeys.push(def.key);
            if (mode === "reset_skill_environment" || !(def.key in variables))
              variables[def.key] = def.defaultValue;
          }
        }
        return serializeSkillEnvironment(
          variables,
          current.example.definitions
        );
      },
      (config) => {
        delete config.skillEnvVars[manifest.name];
        const info = config.builtinInstallRecords[manifest.name];
        if (info) info.userModified = true;
      }
    );
    return { addedKeys };
  }
  private async installSingle(
    source: string,
    customName?: unknown,
    builtin = false,
    replace = false
  ): Promise<SkillManifest> {
    const actual = await this.findSingle(source);
    const manifest = await parseSkill(actual, "preview");
    if (!manifest) throw new Error("无效的技能目录");
    const name = customName == null ? manifest.name : skillName(customName);
    await this.transaction([{ source: actual, name, builtin, replace }]);
    return (await parseSkill(await this.target("skills/" + name), "user"))!;
  }
  private async processSettings() {
    return this.host.processSettings
      ? this.host.processSettings()
      : migrateScriptEngines(
          {},
          (await this.settings.read()).config.runtimeSettings
        );
  }
  private async executeScript(
    manifest: SkillManifest,
    args: Record<string, unknown>
  ) {
    await this.migrateEnvironment(manifest);
    const settings = await this.processSettings();
    const environment = await readSkillEnvironment(manifest);
    return executeSkillScript(
      manifest,
      args,
      this.runProcess,
      this.operationSignal ?? this.controller.signal,
      this.execution,
      settings,
      environment.variables
    );
  }
  private async builtinRoot(): Promise<string> {
    return filePath(
      typeof this.host.builtinRoot === "string"
        ? this.host.builtinRoot
        : await this.host.builtinRoot()
    );
  }
  private async builtinList(): Promise<AvailableSkillInfo[]> {
    const result: AvailableSkillInfo[] = [];
    for (const directory of await listSkillRoots(await this.builtinRoot())) {
      const manifest = await parseSkill(directory, "builtin");
      if (manifest)
        result.push({
          id: path.basename(directory),
          name: manifest.name,
          description: manifest.description,
          version: manifest.metadata?.version ?? "1.0.0",
          metadata: manifest.metadata,
        });
    }
    return result;
  }
  private async dispatch(
    name: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    switch (name) {
      case "get_all_skill_manifests":
        return this.all(args.externalPaths);
      case "get_well_known_skill_paths":
        return [
          ["agents", "通用跨平台标准 (Agents)", ".agents"],
          ["claude", "Claude Code", ".claude"],
          ["cursor", "Cursor", ".cursor"],
          ["gemini", "Gemini CLI", ".gemini"],
          ["copilot", "GitHub Copilot", ".copilot"],
        ].map(([id, label, directory]) => ({
          id,
          label,
          defaultPath: path.join(
            this.host.home ?? os.homedir(),
            directory,
            "skills"
          ),
        }));
      case "read_skill_resource": {
        const manifest = await this.manifest(args.skillId);
        const filename = await skillPath(
          manifest.basePath,
          text(args.relativePath).replace(/\\/g, "/")
        );
        try {
          return await readSkillText(filename);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            throw new Error("文件不存在: " + args.relativePath);
          throw error;
        }
      }
      case "write_skill_resource": {
        const manifest = await this.manifest(args.skillId);
        if (manifest.source === "builtin")
          throw new Error("内置技能资源为只读，请先安装");
        if (
          typeof args.content !== "string" ||
          Buffer.byteLength(args.content) > 8 * 1024 ** 2
        )
          throw new Error("技能文本超出大小上限");
        await this.resourceTransaction(
          manifest,
          text(args.relativePath).replace(/\\/g, "/"),
          args.content,
          (config) => {
            const info = config.builtinInstallRecords[manifest.name];
            if (info) info.userModified = true;
          }
        );
        return;
      }
      case "list_skill_directory": {
        const manifest = await this.manifest(args.skillId);
        const directory = args.subDir
          ? await skillPath(
              manifest.basePath,
              text(args.subDir).replace(/\\/g, "/")
            )
          : manifest.basePath;
        return (await fs.readdir(directory)).sort();
      }
      case "read_skill_environment":
        return readSkillEnvironment(await this.manifest(args.skillId));
      case "migrate_skill_environment":
        return this.migrateEnvironment(await this.manifest(args.skillId));
      case "save_skill_environment":
      case "sync_skill_environment":
      case "reset_skill_environment":
        return this.writeEnvironment(
          await this.manifest(args.skillId),
          args,
          name
        );
      case "run_skill_script": {
        if (args.runtimeSettings !== undefined || args.envVars !== undefined)
          throw new ToolRuntimeError(
            "SKILL_ARGUMENTS_INVALID",
            "脚本运行环境由技能保存配置提供，请更新调用参数"
          );
        const manifest = await this.manifest(args.skillId);
        return this.executeScript(manifest, args);
      }
      case "list_builtin_skills":
        return this.builtinList();
      case "get_builtin_skill_version": {
        const id = skillName(args.skillId);
        return (
          (await this.builtinList()).find((item) => item.id === id)?.metadata
            ?.version ?? null
        );
      }
      case "install_builtin_skill":
      case "reset_skill_to_builtin": {
        const id = skillName(args.skillId);
        const source = await skillPath(await this.builtinRoot(), id);
        await this.installSingle(
          source,
          id,
          true,
          name === "reset_skill_to_builtin"
        );
        return;
      }
      case "preview_skill_manifest": {
        let source = filePath(args.path);
        if ((await fs.stat(source)).isFile()) {
          if (path.basename(source).toLowerCase() !== "skill.md")
            throw new Error("请选择 SKILL.md 或技能目录");
          source = path.dirname(source);
        }
        const manifest = await parseSkill(source, "preview");
        if (!manifest) throw new Error("无效的技能目录");
        return manifest;
      }
      case "detect_skill_package":
        return (await this.packages.detect(filePath(args.path))).packageInfo;
      case "prepare_and_detect_package":
        return this.packages.prepare(
          text(args.inputType),
          text(args.pathOrUrl)
        );
      case "clean_temp_dir":
        return this.packages.clean(text(args.tempPath));
      case "install_skill_from_dir":
        return this.installSingle(filePath(args.sourceDir), args.customName);
      case "install_skill_from_zip_file":
      case "install_skill_from_zip":
      case "install_skill_from_git": {
        const input =
          name === "install_skill_from_zip_file"
            ? "zip_file"
            : name === "install_skill_from_zip"
              ? "url"
              : "git";
        const prepared = await this.packages.prepare(
          input,
          text(args.zipPath ?? args.zipUrl ?? args.repoUrl)
        );
        try {
          return await this.installSingle(prepared.tempPath, args.customName);
        } finally {
          await this.packages.clean(prepared.tempPath);
        }
      }
      case "uninstall_skill": {
        const manifest = await this.own(args.skillId);
        await this.transaction([], [manifest.name]);
        return;
      }
      case "rename_skill": {
        const manifest = await this.own(args.skillId);
        const newName = skillName(args.newName);
        if (newName === manifest.name) return;
        await this.transaction(
          [{ source: manifest.basePath, name: newName }],
          [manifest.name],
          undefined,
          { from: manifest.name, to: newName }
        );
        return;
      }
      case "get_installed_bundles":
        return this.bundles();
      case "install_bundle": {
        const info = record(args.bundleInfo),
          source = filePath(args.sourcePath);
        const skillsPath =
          info.skillsPath == null ? "" : String(info.skillsPath);
        const directory = skillsPath
          ? await skillPath(source, skillsPath.replace(/\\/g, "/"))
          : source;
        if (!Array.isArray(info.selectedSkills) || !info.selectedSkills.length)
          throw new Error("请选择要安装的技能");
        const plans: Installation[] = [];
        for (const id of info.selectedSkills) {
          const skillSource = await skillPath(directory, component(id));
          const manifest = await parseSkill(skillSource, "preview");
          if (!manifest) throw new Error("所选技能目录无效: " + id);
          plans.push({
            source: skillSource,
            name: manifest.name,
            replace: true,
          });
        }
        const metadata: BundleMetadata = {
          name: component(info.name),
          version: typeof info.version === "string" ? info.version : "1.0.0",
          skillIds: plans.map((item) => item.name),
          installedAt: new Date().toISOString(),
          installMethod:
            typeof info.installMethod === "string"
              ? info.installMethod
              : "local",
          skillsPath,
        };
        for (const key of [
          "description",
          "author",
          "sourceUrl",
          "license",
        ] as const)
          if (typeof info[key] === "string") metadata[key] = info[key];
        await this.transaction(plans, [], metadata);
        return metadata;
      }
      case "uninstall_bundle": {
        const bundleName = component(args.bundleName),
          bundles = await this.bundles();
        const bundle = bundles.find((item) => item.name === bundleName);
        if (!bundle) throw new Error("未找到技能集合: " + bundleName);
        await this.transaction(
          [],
          bundle.skillIds,
          undefined,
          undefined,
          bundleName
        );
        return;
      }
      default:
        throw new Error("未知技能管理命令: " + name);
    }
  }
}
