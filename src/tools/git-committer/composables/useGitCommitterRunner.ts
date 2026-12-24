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
 * Git Committer 业务编排层
 *
 * 封装：刷新状态、暂存/取消暂存、Diff Tab 管理、AI 生成 commit message、提交/推送。
 */

import { invoke } from "@/platform/native/core";
import { v4 as uuidv4 } from "uuid";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { isAbortError } from "@/llm-apis/common";
import { formatLlmErrorMessage } from "@/llm-apis/error-diagnostics";
import { parseModelCombo } from "@/utils/modelIdUtils";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import type {
  RepoStatus,
  FileStatus,
  DiffTab,
  DiffTabRef,
  RepoTabSession,
  CommitFileDiff,
} from "../types";
import {
  buildCommitPromptMessages,
  buildCommitFileDiff,
  buildTabKey,
  copyTextToClipboard,
  isFileViewTab,
  normalizeGeneratedCommitMessage,
  CHANGES_VIEW_TAB_PATH,
  COMMIT_VIEW_TAB_PATH,
  COMMIT_MESSAGE_TAB_PATH,
  MAX_COMMIT_FILE_DIFF_CHARS,
  MAX_COMMIT_PROMPT_DIFF_CHARS,
  REPO_PROMPT_TAB_PATH,
  REPO_OVERVIEW_TAB_PATH,
} from "../utils";
import { errorHandler } from "./useGitCommitterErrorHandler";
import {
  keepSessionTab,
  openSessionTab,
  type OpenTabOptions,
} from "../utils/gitTabs";
import {
  repositories,
  currentRepoPath,
  currentSession,
  repoStatuses,
  isRefreshing,
  setRepoStatus,
  updateCommitDraft,
  autoPullOnSwitch,
  aiIncludeUnstaged,
  defaultModel,
  commitLanguage,
  getSystemPromptForRepo,
  switchRepo,
} from "./useGitCommitterState";

const logger = createModuleLogger("git-committer/runner");
const { sendRequest } = useLlmRequest();

// ===== AI 生成中止控制 =====
/** 各仓库正在进行的 AI 生成控制器，按仓库路径隔离，支持并发 */
const generationControllers = new Map<string, AbortController>();

/** 中止指定仓库正在进行的 AI 生成；无进行中的生成时静默返回 */
export function abortCommitMessageGeneration(repoPath: string): void {
  const controller = generationControllers.get(repoPath);
  if (!controller) return;
  controller.abort();
  generationControllers.delete(repoPath);
}

// ===== 状态刷新 =====

/** 刷新单个仓库状态 */
export async function refreshStatus(
  repoPath: string
): Promise<RepoStatus | null> {
  if (!repoPath || repoPath === "__panorama__") return null;
  const status = await errorHandler.wrapAsync(
    () => invoke<RepoStatus>("git_get_repo_status", { path: repoPath }),
    { userMessage: "刷新仓库状态失败" }
  );
  if (status) {
    setRepoStatus(repoPath, status);
  }
  return status;
}

/** 并发刷新所有仓库状态 */
export async function refreshAllStatuses(): Promise<void> {
  if (repositories.value.length === 0) return;
  isRefreshing.value = true;
  try {
    await Promise.all(
      repositories.value.map((r) => refreshStatus(r.path).catch(() => null))
    );
  } finally {
    isRefreshing.value = false;
  }
}

/** 刷新当前仓库状态 */
export async function refreshCurrentStatus(): Promise<void> {
  if (!currentRepoPath.value) return;
  await refreshStatus(currentRepoPath.value);
}

// ===== 暂存 / 取消暂存 =====

// 同一文件暂存后又被修改时，两区都有该路径。乐观移动时保留目标区已有的行，
// 避免 Git 刷新前出现重复的列表 key，导致旧行残留。
function moveChanges(
  status: RepoStatus,
  files: string[],
  from: "staged" | "unstaged"
) {
  const to = from === "staged" ? "unstaged" : "staged";
  const selected = new Set(files);
  const existing = new Set(status[to].map((file) => file.path));
  const additions = status[from].filter(
    (file) => selected.has(file.path) && !existing.has(file.path)
  );
  status[from] = status[from].filter((file) => !selected.has(file.path));
  status[to] = [...status[to], ...additions];
}

export async function stageFiles(
  repoPath: string,
  files: string[]
): Promise<void> {
  if (!repoPath || repoPath === "__panorama__" || files.length === 0) return;

  // 乐观更新：在请求发送前，立即在前端将文件从 unstaged 移到 staged
  const status = repoStatuses.value[repoPath];
  const backupStaged = status ? [...status.staged] : [];
  const backupUnstaged = status ? [...status.unstaged] : [];

  if (status) moveChanges(status, files, "unstaged");

  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_stage_files", {
        path: repoPath,
        files,
      });
      return true;
    },
    { userMessage: "暂存文件失败" }
  );

  if (ok) {
    // 后端成功，刷新真实状态
    await refreshStatus(repoPath);
  } else {
    // 后端失败，回滚状态
    if (status) {
      status.staged = backupStaged;
      status.unstaged = backupUnstaged;
    }
  }
}

export async function unstageFiles(
  repoPath: string,
  files: string[]
): Promise<void> {
  if (!repoPath || repoPath === "__panorama__" || files.length === 0) return;

  // 乐观更新：在请求发送前，立即在前端将文件从 staged 移到 unstaged
  const status = repoStatuses.value[repoPath];
  const backupStaged = status ? [...status.staged] : [];
  const backupUnstaged = status ? [...status.unstaged] : [];

  if (status) moveChanges(status, files, "staged");

  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_unstage_files", {
        path: repoPath,
        files,
      });
      return true;
    },
    { userMessage: "取消暂存失败" }
  );

  if (ok) {
    // 后端成功，刷新真实状态
    await refreshStatus(repoPath);
  } else {
    // 后端失败，回滚状态
    if (status) {
      status.staged = backupStaged;
      status.unstaged = backupUnstaged;
    }
  }
}

export async function stageFile(repoPath: string, file: string): Promise<void> {
  await stageFiles(repoPath, [file]);
}

export async function unstageFile(
  repoPath: string,
  file: string
): Promise<void> {
  await unstageFiles(repoPath, [file]);
}

// ===== 放弃更改 =====

export async function discardFiles(
  repoPath: string,
  files: string[]
): Promise<void> {
  if (!repoPath || repoPath === "__panorama__" || files.length === 0) return;

  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_discard_files", {
        path: repoPath,
        files,
      });
      return true;
    },
    { userMessage: "放弃更改失败" }
  );

  if (ok) {
    // 后端成功，刷新真实状态
    await refreshStatus(repoPath);
  }
}

export async function discardFile(
  repoPath: string,
  file: string
): Promise<void> {
  await discardFiles(repoPath, [file]);
}

// ===== Diff Tab 管理 =====

/** 加载单个文件的 diff 内容 */
export async function loadFileDiff(
  repoPath: string,
  filePath: string,
  isStaged: boolean
): Promise<DiffTab | null> {
  if (!repoPath || repoPath === "__panorama__") return null;
  const result = await errorHandler.wrapAsync(
    () =>
      invoke<CommitFileDiff>("git_get_file_diff", {
        path: repoPath,
        filePath,
        isStaged,
      }),
    {
      userMessage: "加载文件差异失败",
      showToUser: false,
    }
  );
  if (!result) return null;
  return {
    path: filePath,
    isStaged,
    original: result.original,
    modified: result.modified,
    isBinary: result.isBinary,
    originalSide: result.originalSide,
    modifiedSide: result.modifiedSide,
    loading: false,
  };
}

/** 加载某次提交中单个文件相对父提交的 diff 内容 */
export async function loadCommitFileDiff(
  repoPath: string,
  commitHash: string,
  filePath: string
): Promise<DiffTab> {
  const base: DiffTab = {
    path: filePath,
    isStaged: false,
    commitHash,
    original: "",
    modified: "",
    isBinary: false,
    loading: false,
  };
  if (!repoPath || repoPath === "__panorama__") {
    return { ...base, error: "无效的仓库路径" };
  }
  const result = await errorHandler.wrapAsync(
    () =>
      invoke<CommitFileDiff>("git_get_commit_file_diff", {
        path: repoPath,
        hash: commitHash,
        filePath,
      }),
    {
      userMessage: "加载提交文件差异失败",
      showToUser: false,
    }
  );
  if (!result) {
    return { ...base, error: "加载提交文件差异失败，该提交可能已不存在" };
  }
  return {
    ...base,
    original: result.original,
    modified: result.modified,
    isBinary: result.isBinary,
    originalSide: result.originalSide,
    modifiedSide: result.modifiedSide,
  };
}

/** 复制菜单所指文件版本的完整文本。文件预览标签读取当前工作区。 */
export async function copyGitFileContent(
  repoPath: string,
  file: DiffTabRef
): Promise<void> {
  if (!repoPath || repoPath === "__panorama__") return;

  const diff = await errorHandler.wrapAsync(
    () =>
      file.commitHash
        ? invoke<CommitFileDiff>("git_get_commit_file_diff", {
            path: repoPath,
            hash: file.commitHash,
            filePath: file.path,
          })
        : invoke<CommitFileDiff>("git_get_file_diff", {
            path: repoPath,
            filePath: file.path,
            isStaged: file.isStaged && !isFileViewTab(file),
          }),
    { userMessage: "读取文件内容失败" }
  );
  if (!diff) return;
  const deleted = !diff.modifiedSide.exists;
  if (deleted && !diff.originalSide.exists) {
    customMessage.warning("找不到可复制的文件版本");
    return;
  }
  if (diff.isBinary) {
    customMessage.warning("该文件差异无法读取为文本");
    return;
  }
  await copyTextToClipboard(
    deleted ? diff.original : diff.modified,
    deleted ? "已复制删除前的文件内容" : "已复制文件内容"
  );
}

/** 打开或激活一个标签页（按唯一键去重） */
function openTab(
  ref: DiffTabRef,
  options?: OpenTabOptions,
  session: RepoTabSession = currentSession.value
): void {
  openSessionTab(session, ref, options);
}

/** 将预览标签固定，供双击与右键菜单复用。 */
export function keepDiffTab(
  ref: DiffTabRef,
  session: RepoTabSession = currentSession.value
): void {
  keepSessionTab(session, ref);
}

/** 打开或激活一个 Diff 标签页 */
export async function openDiffTab(
  filePath: string,
  isStaged: boolean,
  options?: OpenTabOptions,
  session?: RepoTabSession
): Promise<void> {
  openTab({ path: filePath, isStaged }, options, session);
}

/**
 * 打开或激活一个文件内容标签页（非 diff，直接查看文档现状）。
 * 始终读取工作区当前内容；暂存来源仅用于标签分组展示。
 */
export function openFileTab(
  filePath: string,
  isStaged = false,
  options?: OpenTabOptions,
  session?: RepoTabSession
): void {
  openTab({ path: filePath, isStaged, viewMode: "file" }, options, session);
}

/** 打开或激活某次提交中单个文件的 Diff 标签页 */
export function openCommitFileDiffTab(
  commitHash: string,
  filePath: string,
  options?: OpenTabOptions,
  session?: RepoTabSession
): void {
  openTab({ path: filePath, isStaged: false, commitHash }, options, session);
}

/** 打开或激活某次提交的多文件 Diff 总览标签页 */
export function openCommitChangesTab(commitHash: string): void {
  openTab({ path: COMMIT_VIEW_TAB_PATH, isStaged: false, commitHash });
}

/** 打开或激活工作区/暂存区的多文件 Diff 总览标签页 */
export function openChangesTab(
  isStaged: boolean,
  session?: RepoTabSession
): void {
  openTab({ path: CHANGES_VIEW_TAB_PATH, isStaged }, undefined, session);
}

/** 打开或激活提交信息编辑标签页 */
export function openCommitMessageTab(session?: RepoTabSession): void {
  openTab(
    { path: COMMIT_MESSAGE_TAB_PATH, isStaged: false },
    undefined,
    session
  );
}

/** 打开或激活仓库全景概览仪表盘标签页 */
export function openRepoOverviewTab(): void {
  openTab({ path: REPO_OVERVIEW_TAB_PATH, isStaged: false });
}

/** 关闭一个标签页 */
export function closeDiffTab(
  ref: DiffTabRef,
  session: RepoTabSession = currentSession.value
): void {
  const key = buildTabKey(ref);
  session.openTabs = session.openTabs.filter((t) => buildTabKey(t) !== key);
  if (session.activeTabPath === key) {
    const first = session.openTabs[0];
    session.activeTabPath = first ? buildTabKey(first) : "";
  }
}

/**
 * 批量关闭标签页后的激活键回落：
 * 原激活 Tab 仍在时保持不变，否则激活剩余列表的第一个。
 */
function resolveActiveTabAfterClose(
  session: RepoTabSession,
  previousActiveKey: string
): void {
  const stillOpen = session.openTabs.some(
    (t) => buildTabKey(t) === previousActiveKey
  );
  if (stillOpen) return;
  const first = session.openTabs[0];
  session.activeTabPath = first ? buildTabKey(first) : "";
}

/** 关闭除指定标签页外的所有标签页 */
export function closeOtherDiffTabs(
  ref: DiffTabRef,
  session: RepoTabSession = currentSession.value
): void {
  const key = buildTabKey(ref);
  const previousActiveKey = session.activeTabPath;
  session.openTabs = session.openTabs.filter((t) => buildTabKey(t) === key);
  resolveActiveTabAfterClose(session, previousActiveKey);
}

/** 关闭指定标签页右侧的所有标签页（按打开顺序） */
export function closeDiffTabsToRight(
  ref: DiffTabRef,
  session: RepoTabSession = currentSession.value
): void {
  const key = buildTabKey(ref);
  const index = session.openTabs.findIndex((t) => buildTabKey(t) === key);
  if (index < 0) return;
  const previousActiveKey = session.activeTabPath;
  session.openTabs = session.openTabs.slice(0, index + 1);
  resolveActiveTabAfterClose(session, previousActiveKey);
}

/** 关闭所有标签页 */
export function closeAllDiffTabs(
  session: RepoTabSession = currentSession.value
): void {
  session.openTabs = [];
  session.activeTabPath = "";
}

/** 打开或激活当前仓库的 AI 提示词编辑标签页 */
export function openRepoPromptTab(): void {
  openTab({ path: REPO_PROMPT_TAB_PATH, isStaged: false });
}

// ===== 提交 / 推送 / 拉取 =====

/** 执行提交 */
export async function executeCommit(
  repoPath: string,
  message: string,
  pushAfter: boolean = false
): Promise<boolean> {
  if (!repoPath || repoPath === "__panorama__") return false;
  if (!message.trim()) {
    customMessage.warning("提交信息不能为空");
    return false;
  }
  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_commit", {
        path: repoPath,
        message,
      });
      return true;
    },
    { userMessage: "提交失败" }
  );
  if (!ok) return false;

  customMessage.success(`提交成功: ${repoPath.split(/[/\\]/).pop()}`);
  if (repoPath === currentRepoPath.value) {
    updateCommitDraft("");
  }
  await refreshStatus(repoPath);

  if (pushAfter) {
    await pushRepo(repoPath);
  }
  return true;
}

/** 推送指定仓库 */
export async function pushRepo(repoPath: string): Promise<boolean> {
  if (!repoPath || repoPath === "__panorama__") return false;
  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_push", { path: repoPath });
      return true;
    },
    { userMessage: "推送失败" }
  );
  if (ok) {
    customMessage.success("推送成功");
    await refreshStatus(repoPath);
    return true;
  }
  return false;
}

/** 拉取指定仓库 */
export async function pullRepo(repoPath: string): Promise<boolean> {
  if (!repoPath || repoPath === "__panorama__") return false;
  const ok = await errorHandler.wrapAsync(
    async () => {
      await invoke<void>("git_pull", { path: repoPath });
      return true;
    },
    { userMessage: "拉取失败" }
  );
  if (ok) {
    customMessage.success("拉取成功");
    await refreshStatus(repoPath);
    return true;
  }
  return false;
}

/** 切换仓库（带可选的自动拉取） */
export async function switchRepoWithAutoPull(path: string): Promise<void> {
  if (path === currentRepoPath.value) return;
  switchRepo(path);
  if (path === "__panorama__") return;
  if (autoPullOnSwitch.value) {
    await pullRepo(path);
  }
  await refreshStatus(path);
}

// ===== AI 生成 Commit Message =====

/** 获取指定仓库需提交的文件列表（staged 优先，可选包含 unstaged） */
export function getCommitCandidateFiles(repoPath: string): {
  files: FileStatus[];
  isStaged: boolean;
} {
  const status = repoStatuses.value[repoPath];
  if (!status) return { files: [], isStaged: false };

  if (status.staged.length > 0) {
    return { files: status.staged, isStaged: true };
  }
  if (aiIncludeUnstaged.value && status.unstaged.length > 0) {
    return { files: status.unstaged, isStaged: false };
  }
  return { files: [], isStaged: false };
}

/** 组装指定仓库候选文件的 diff 文本（用于 LLM Prompt） */
export async function buildDiffPrompt(
  repoPath: string,
  candidates = getCommitCandidateFiles(repoPath),
  signal?: AbortSignal
): Promise<string | null> {
  const { files, isStaged } = candidates;
  if (files.length === 0) {
    return null;
  }

  const parts: string[] = [];
  let totalChars = 0;
  for (let index = 0; index < files.length; index += 1) {
    const f = files[index];
    // 文件 diff 通过 IPC 逐个读取；无法取消当前 IPC 时，至少在文件之间及时停止。
    if (signal?.aborted) return null;
    if (f.isBinary) {
      const binaryDiff = `### ${f.path} (${f.status})\n[二进制文件，无文本差异]`;
      if (totalChars + binaryDiff.length > MAX_COMMIT_PROMPT_DIFF_CHARS) {
        parts.push(
          `[…] 其余 ${files.length - index} 个文件未放入提交信息上下文`
        );
        break;
      }
      parts.push(binaryDiff);
      totalChars += binaryDiff.length;
      continue;
    }
    const diff = await loadFileDiff(repoPath, f.path, isStaged);
    if (signal?.aborted) return null;
    if (!diff || diff.isBinary) {
      const binaryDiff = `### ${f.path} (${f.status})\n[二进制文件，无文本差异]`;
      if (totalChars + binaryDiff.length > MAX_COMMIT_PROMPT_DIFF_CHARS) {
        parts.push(
          `[…] 其余 ${files.length - index} 个文件未放入提交信息上下文`
        );
        break;
      }
      parts.push(binaryDiff);
      totalChars += binaryDiff.length;
      continue;
    }
    const fileDiff = buildCommitFileDiff(
      f.path,
      f.status,
      diff.original,
      diff.modified,
      MAX_COMMIT_FILE_DIFF_CHARS
    );
    const remainingChars = MAX_COMMIT_PROMPT_DIFF_CHARS - totalChars;
    if (remainingChars <= 0) {
      parts.push(`[…] 其余 ${files.length - index} 个文件未放入提交信息上下文`);
      break;
    }
    if (fileDiff.length > remainingChars) {
      parts.push(
        buildCommitFileDiff(
          f.path,
          f.status,
          diff.original,
          diff.modified,
          remainingChars
        )
      );
      parts.push(
        `[…] 其余 ${files.length - index - 1} 个文件未放入提交信息上下文`
      );
      break;
    }
    parts.push(fileDiff);
    totalChars += fileDiff.length;
  }
  return parts.join("\n\n");
}

/** 调用 LLM 流式生成指定仓库的 commit message */
export async function generateCommitMessage(
  repoPath: string,
  onStream: (chunk: string) => void,
  signal?: AbortSignal
): Promise<string | null> {
  const repoLabel = repoPath.split(/[/\\]/).pop() || "repo";
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  // 从 diff 构建阶段就注册控制器，确保用户可以中止整个生成流程。
  generationControllers.set(repoPath, controller);

  try {
    const combo = defaultModel.value;
    const [profileId, modelId] = parseModelCombo(combo);
    if (!profileId || !modelId) {
      customMessage.warning("请先在设置中选择 AI 模型");
      return null;
    }
    if (controller.signal.aborted) return null;

    const candidates = getCommitCandidateFiles(repoPath);
    const diffText = await buildDiffPrompt(
      repoPath,
      candidates,
      controller.signal
    );
    if (controller.signal.aborted) return null;
    if (!diffText) {
      customMessage.warning("没有可生成提交信息的文件变更");
      return null;
    }

    const systemPromptText = getSystemPromptForRepo(repoPath);
    const { files, isStaged } = candidates;
    const status = repoStatuses.value[repoPath];
    const messages = buildCommitPromptMessages({
      systemPrompt: systemPromptText,
      language: commitLanguage.value,
      branch: status?.branch || "",
      files,
      isStaged,
      diff: diffText,
    });
    const repository = repositories.value.find(
      (repo) => repo.path === repoPath
    );
    if (!repository) {
      customMessage.warning("请先添加仓库");
      return null;
    }
    // 仓库身份关联多次操作，每次生成仍使用独立请求身份。
    const requestId = `gc-${repository.id}-${uuidv4()}`;

    const response = await sendRequest({
      textResult: {
        name: "commit_message",
        field: "message",
        description: "最终 Git 提交信息，包含标题和任务要求的正文与换行",
      },
      profileId,
      modelId,
      messages,
      stream: true,
      onStream: (chunk: string) => onStream(chunk),
      signal: controller.signal,
      requestId,
      inspectorContext: {
        toolName: "git-committer",
        purpose: "generate-commit-message",
      },
    } as any);
    return response?.content
      ? normalizeGeneratedCommitMessage(response.content)
      : null;
  } catch (error) {
    if (isAbortError(error, controller.signal)) {
      logger.debug("AI 生成已中止", { repo: repoLabel });
      return null;
    }
    errorHandler.handle(error, {
      userMessage: `AI 生成提交信息失败: ${repoLabel}`,
      formatDisplayMessage: () => formatLlmErrorMessage(error),
    });
    return null;
  } finally {
    // 仅清理本次注册的控制器，避免并发生成时误删后注册的控制器
    if (generationControllers.get(repoPath) === controller) {
      generationControllers.delete(repoPath);
    }
    signal?.removeEventListener("abort", forwardAbort);
  }
}

// ===== 全局一键操作 (全景模式下沉逻辑) =====

/** 一键暂存所有活跃仓库 */
export async function stageAllRepos(
  activeRepos: { path: string }[]
): Promise<void> {
  await Promise.all(
    activeRepos.map(async (repo) => {
      const status = repoStatuses.value[repo.path];
      if (!status) return;
      const files = status.unstaged.map((f) => f.path);
      if (files.length > 0) {
        await stageFiles(repo.path, files);
      }
    })
  );
}

/** 一键取消暂存所有活跃仓库 */
export async function unstageAllRepos(
  activeRepos: { path: string }[]
): Promise<void> {
  await Promise.all(
    activeRepos.map(async (repo) => {
      const status = repoStatuses.value[repo.path];
      if (!status) return;
      const files = status.staged.map((f) => f.path);
      if (files.length > 0) {
        await unstageFiles(repo.path, files);
      }
    })
  );
}

/** 一键推送所有有未推送提交的仓库 */
export async function pushAllRepos(): Promise<number> {
  let successCount = 0;
  for (const repo of repositories.value) {
    const status = repoStatuses.value[repo.path];
    if (status && status.ahead > 0) {
      const ok = await pushRepo(repo.path);
      if (ok) successCount++;
    }
  }
  return successCount;
}
