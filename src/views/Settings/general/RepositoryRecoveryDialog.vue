<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { open as openDialog } from "@/platform/native/dialog";
import type {
  RetainedRepositoryRecovery,
  RepositoryOrphanWorkspace,
  RepositoryInputStatus,
  RepositoryRecoveryStatus,
} from "@/shared/runtime/repository-archive";
import { formatDateTime } from "@/utils/time";
import { getAppConfigDir } from "@/utils/appPath";
import { invoke } from "@/platform/native/core";
import { relaunch } from "@/platform/native/process";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const visible = defineModel<boolean>({ required: true });
const logger = createModuleLogger("RepositoryRecovery");
const errors = createModuleErrorHandler("RepositoryRecovery");
const state = ref<RepositoryRecoveryStatus>();
const busy = ref(false);
const problem = ref("");
const problemSite = ref<string>();
const exportingSite = ref<string>();
const cleaningSite = ref<string>();
const groups = computed(() =>
  state.value
    ? [
        {
          title: "已保留现场",
          count: state.value.retainedCount,
          sites: state.value.retained,
          completed: false,
        },
        {
          title: "已完成移交",
          count: state.value.completedCount,
          sites: state.value.completed,
          completed: true,
        },
      ].filter((group) => group.count > 0)
    : []
);
const summary = computed(() => {
  if (!state.value) return "检查中断导入留下的配置文件及旧内容保护区。";
  if (state.value.issues.length)
    return state.value.restartRequired
      ? "配置恢复需要处理。请先重启应用，让后台进入恢复状态。"
      : `有 ${state.value.pendingCount} 处文件现场需要检查。请将需要保留的改动另存，处理提示中的路径后重新尝试。`;
  if (
    state.value.inputCount &&
    state.value.inputs?.some((input) => input.problem)
  )
    return `有 ${state.value.inputCount} 处导入暂存需要检查，请按显示路径保存要保留的文件。`;
  if (state.value.inputOrphanCount)
    return `发现 ${state.value.inputOrphanCount} 处遗留导入目录，请确认原实例已退出，再登记保留并另存。`;
  if (state.value.legacyTransferCount)
    return `发现 ${state.value.legacyTransferCount} 处旧暂存目录，请确认原实例已退出，再登记保留并另存。`;
  if (state.value.orphanCount)
    return `发现 ${state.value.orphanCount} 处遗留工作目录，可登记保留后另存与整理。`;
  if (state.value.retained.some((site) => site.cleanup))
    return "已确认的现场清理仍有剩余文件，请核对提示后继续处理。副本位置和清理进度已保存。";
  if (state.value.retainedCount)
    return state.value.restartRequired
      ? "已采纳当前文件，旧内容与暂存继续保留。请重启应用以重新加载配置与数据库。"
      : `文件恢复检查已通过，另有 ${state.value.retainedCount} 处保留现场可供核对。`;
  if (state.value.completedCount && !state.value.restartRequired)
    return `文件恢复检查已通过，${state.value.completedCount} 处现场已完成移交。`;
  return state.value.restartRequired
    ? "文件现场已处理完成，请重启应用以重新加载配置与数据库。"
    : "配置恢复检查完成，当前文件现场已清理。";
});
async function inspect(retry = false, reviewToken?: string) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  problemSite.value = undefined;
  try {
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        reviewToken
          ? "repositories.preserveRecovery"
          : retry
            ? "repositories.retryRecovery"
            : "repositories.readRecovery",
        reviewToken ? { reviewToken } : null,
        120000
      );
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
    logger.error("配置恢复检查失败", error);
  } finally {
    busy.value = false;
  }
}
async function retry() {
  try {
    await ElMessageBox.confirm(
      "继续按已保存的提交结果完成恢复。需要保留的外部改动请先另存，目标、暂存和保护区仍会经过身份校验。",
      "重新尝试配置恢复",
      {
        confirmButtonText: "重新尝试",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  await inspect(true);
}
async function preserve() {
  const token = state.value?.reviewToken;
  if (!token) return;
  try {
    await ElMessageBox.confirm(
      `将采纳当前 ${state.value!.pendingCount} 个目标文件并停止本次自动补偿。请先人工核对关联配置。旧内容、暂存及原恢复记录继续保留，可在“已保留现场”查看；重启后直接加载当前文件。`,
      "采纳当前文件并保留现场",
      {
        confirmButtonText: "确认采纳",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  await inspect(false, token);
}
async function openDirectory() {
  try {
    await invoke("open_file_directory", { filePath: await getAppConfigDir() });
  } catch (error) {
    errors.error(error, "打开配置目录失败");
  }
}
async function siteFailure(siteId: string, error: unknown, message: string) {
  problem.value = error instanceof Error ? error.message : String(error);
  problemSite.value = siteId;
  logger.error(message, error);
  try {
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        "repositories.readRecovery",
        null,
        120000
      );
  } catch {
    /* Preserve the original actionable failure. */
  }
}
async function retainInput(
  input: Pick<
    RepositoryInputStatus,
    "operationId" | "directory" | "reviewToken"
  >,
  unregistered = false
) {
  if (busy.value || !input.reviewToken) return;
  busy.value = true;
  problem.value = "";
  problemSite.value = input.directory;
  try {
    await ElMessageBox.confirm(
      unregistered
        ? "此目录缺少原输入登记。请先确认相关原应用实例已经退出，再登记为保留现场；现有文件保持原样，随后可另存核对并确认清理。"
        : "将把此导入暂存登记为保留现场，现有文件保持原样。登记后可另存并核对副本，再确认清理原目录。",
      "保留导入暂存",
      {
        confirmButtonText: "确认登记",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        "repositories.retainInput",
        { operationId: input.operationId, reviewToken: input.reviewToken },
        120000
      );
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      await siteFailure(input.directory, error, "导入暂存登记失败");
  } finally {
    busy.value = false;
  }
}
async function retainWorkspace(
  workspace: RepositoryOrphanWorkspace,
  legacy = false
) {
  if (busy.value || !workspace.reviewToken) return;
  busy.value = true;
  problem.value = "";
  problemSite.value = workspace.directory;
  try {
    await ElMessageBox.confirm(
      legacy
        ? "请确认使用旧暂存目录的原应用实例已经退出。登记后会保留整份旧导入与兼容导出文件，并停止接受此旧路径的新导入；随后可另存、核对并确认清理。"
        : "将把此目录登记为独立保留现场。请确认原后台已经退出；登记后可另存副本、核对并显式清理原目录。目录内现有文件保持原样。",
      legacy ? "保留旧暂存目录" : "登记遗留工作目录",
      {
        confirmButtonText: "确认登记",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        legacy
          ? "repositories.retainLegacyTransfer"
          : "repositories.retainWorkspace",
        { name: workspace.name, reviewToken: workspace.reviewToken },
        120000
      );
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      await siteFailure(workspace.directory, error, "遗留工作目录登记失败");
  } finally {
    busy.value = false;
  }
}
async function finishSite(site: RetainedRepositoryRecovery) {
  if (busy.value || !site.export) return;
  busy.value = true;
  cleaningSite.value = site.siteId;
  problem.value = "";
  problemSite.value = undefined;
  try {
    await ElMessageBox.confirm(
      site.cleanup
        ? "将重新核对目的地并继续已确认的清理。新增、修改或替换的内容会留待处理。"
        : site.kind
          ? `将以副本 ${site.export.destinationPath} 保存遗留工作文件及来源记录。重新核对通过后，清理原工作目录及本次应用内工作副本。中断后可继续清理。请确认保存位置长期可用。`
          : `将以副本 ${site.export.destinationPath} 保留本次现场。重新核对通过后，清理原保护区、暂存及本次应用内工作副本；当前目标保持原样。中断后可继续清理。请确认保存位置长期可用。`,
      site.cleanup ? "继续清理保留现场" : "确认移交并清理",
      {
        confirmButtonText: site.cleanup ? "继续清理" : "确认清理",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        "repositories.finishRecovery",
        { siteId: site.siteId, operationId: site.export.operationId },
        120000
      );
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      await siteFailure(site.siteId, error, "保留现场清理失败");
  } finally {
    cleaningSite.value = undefined;
    busy.value = false;
  }
}
async function tidySite(site: RetainedRepositoryRecovery) {
  if (busy.value) return;
  busy.value = true;
  cleaningSite.value = site.siteId;
  problem.value = "";
  problemSite.value = undefined;
  try {
    await ElMessageBox.confirm(
      "将在原保存目录中，逐份另存历史工作副本、传输记录与来源信息。每份核对通过后清理对应工作目录，最后整理应用内恢复记录。已有副本和当前目标继续保留；中断后可继续处理。",
      site.storage ? "继续整理工作目录" : "整理工作目录",
      {
        confirmButtonText: "确认整理",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        "repositories.tidyRecovery",
        { siteId: site.siteId },
        120000
      );
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      await siteFailure(site.siteId, error, "工作目录整理失败");
  } finally {
    cleaningSite.value = undefined;
    busy.value = false;
  }
}
async function openStorage(site: RetainedRepositoryRecovery) {
  if (!site.storage) return;
  try {
    await invoke("open_file_directory", { filePath: site.storage.directory });
  } catch (error) {
    errors.error(error, "打开历史副本目录失败");
  }
}
async function openRescue(site: RetainedRepositoryRecovery) {
  if (!site.cleanup?.rescuePath) return;
  try {
    await invoke("open_file_directory", {
      filePath: site.cleanup.rescuePath,
    });
  } catch (error) {
    errors.error(error, "打开救援副本目录失败");
  }
}
async function exportSite(site: RetainedRepositoryRecovery, choose = false) {
  if (busy.value) return;
  busy.value = true;
  exportingSite.value = site.siteId;
  problem.value = "";
  problemSite.value = undefined;
  try {
    let command = site.export
      ? {
          siteId: site.siteId,
          operationId: site.export.operationId,
          directory: site.export.directory,
        }
      : undefined;
    if (choose || !command) {
      const directory = await openDialog({
        directory: true,
        multiple: false,
        title: "另存保留现场：请选择独立目录",
      });
      if (typeof directory !== "string") return;
      await ElMessageBox.confirm(
        "将复制旧内容、暂存和来源记录，并逐项核对目的地。副本可能包含配置与凭据，请选择可信的保存位置。原现场继续保留。",
        "另存保留现场",
        {
          confirmButtonText: "开始另存",
          cancelButtonText: "取消",
          lockScroll: false,
        }
      );
      command = {
        siteId: site.siteId,
        operationId: crypto.randomUUID(),
        directory,
      };
    }
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        "repositories.exportRecovery",
        command,
        120000
      );
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    await siteFailure(site.siteId, error, "保留现场另存或核对失败");
  } finally {
    exportingSite.value = undefined;
    busy.value = false;
  }
}
async function openExport(site: RetainedRepositoryRecovery) {
  if (!site.export) return;
  try {
    await invoke("open_file_directory", {
      filePath: site.export.destinationPath + "/recovery.json",
    });
  } catch (error) {
    errors.error(error, "打开副本目录失败");
  }
}
async function restart() {
  try {
    await ElMessageBox.confirm(
      "应用将关闭并重新加载，请先保存其他工作。",
      "重启应用",
      {
        confirmButtonText: "重启",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  busy.value = true;
  try {
    await relaunch();
  } catch (error) {
    errors.error(error, "重启失败，请手动退出后重新打开应用");
  } finally {
    busy.value = false;
  }
}
watch(visible, (value) => {
  if (value) {
    state.value = undefined;
    void inspect();
  }
});
</script>
<template>
  <BaseDialog
    v-model="visible"
    title="配置恢复检查"
    width="700px"
    max-height="80vh"
  >
    <div class="recovery-body" :aria-busy="busy">
      <p role="status">{{ summary }}</p>
      <p v-if="problem && !problemSite" class="recovery-error" role="alert">
        {{ problem }}
      </p>
      <p v-if="state?.reviewProblem" class="recovery-hint">
        {{ state.reviewProblem }}
      </p>
      <p
        v-if="state && state.pendingCount > state.issues.length"
        class="recovery-hint"
      >
        先显示前 {{ state.issues.length }} 处现场，处理后刷新可继续查看。
      </p>
      <ol v-if="state?.issues.length" class="recovery-issues">
        <li v-for="issue in state.issues" :key="issue.backupPath">
          <p>{{ issue.reason || issue.message }}</p>
          <dl>
            <dt>目标文件</dt>
            <dd>{{ issue.targetPath }}</dd>
            <dt>旧内容保护区</dt>
            <dd>{{ issue.backupPath }}</dd>
            <dt>暂存路径</dt>
            <dd>{{ issue.stagePath }}</dd>
          </dl>
          <p v-if="!issue.retryable" class="recovery-hint">
            此现场需要人工核对；请保留文件和恢复记录。
          </p>
        </li>
      </ol>
      <p v-if="state?.inputProblem" class="recovery-error" role="alert">
        {{ state.inputProblem }}
      </p>
      <details v-if="state?.inputCount" class="retained-sites">
        <summary>导入暂存（{{ state.inputCount }} 处）</summary>
        <ol class="recovery-issues">
          <li v-for="input in state.inputs" :key="input.operationId">
            <dl>
              <dt>暂存目录</dt>
              <dd>{{ input.directory }}</dd>
              <dt>状态</dt>
              <dd>
                {{
                  input.phase === "writing"
                    ? "宿主正在准备文件"
                    : input.phase === "sealed"
                      ? "文件已核对，等待导入收尾"
                      : input.phase === "released"
                        ? "剩余文件待整理"
                        : input.phase === "retained"
                          ? "移交已受理，可继续登记"
                          : "导入中断，工作文件已保留"
                }}
              </dd>
            </dl>
            <p v-if="input.problem" class="recovery-error">
              {{ input.problem }}
            </p>
            <p v-if="input.reviewProblem" class="recovery-error">
              {{ input.reviewProblem }}
            </p>
            <div class="recovery-actions">
              <el-button
                :disabled="busy || !input.reviewToken"
                @click="retainInput(input)"
                >登记保留</el-button
              >
            </div>
            <p
              v-if="problemSite === input.directory && problem"
              class="recovery-error"
              role="alert"
            >
              {{ problem }}
            </p>
          </li>
        </ol>
        <p class="recovery-hint">
          正在进行的导入由宿主持有；可登记的暂存会转入保留现场，再另存副本并确认清理。
        </p>
      </details>
      <p v-if="state?.inputOrphanProblem" class="recovery-error" role="alert">
        {{ state.inputOrphanProblem }}
      </p>
      <details v-if="state?.inputOrphanCount" class="retained-sites" open>
        <summary>遗留导入目录（{{ state.inputOrphanCount }} 处）</summary>
        <p class="recovery-hint">
          请先确认相关原应用实例已退出。登记保留后，可另存副本并核对，再确认清理。
        </p>
        <ol class="recovery-issues">
          <li v-for="input in state.inputOrphans" :key="input.directory">
            <dl>
              <dt>输入目录</dt>
              <dd>{{ input.directory }}</dd>
              <template v-if="!input.registrationPending && input.reviewToken">
                <dt>文件数量</dt>
                <dd>{{ input.fileCount }}</dd>
                <dt>文件大小</dt>
                <dd>{{ (input.totalBytes / 1024 / 1024).toFixed(1) }} MB</dd>
              </template>
            </dl>
            <p v-if="input.registrationPending" class="recovery-hint">
              登记已受理，可沿原记录继续。
            </p>
            <p v-if="input.problem" class="recovery-error">
              {{ input.problem }}
            </p>
            <div class="site-actions">
              <el-button
                :disabled="busy || !input.reviewToken"
                @click="
                  retainInput(
                    {
                      operationId: input.name,
                      directory: input.directory,
                      reviewToken: input.reviewToken,
                    },
                    true
                  )
                "
                >登记保留</el-button
              >
            </div>
            <p
              v-if="problemSite === input.directory && problem"
              class="recovery-error"
              role="alert"
            >
              {{ problem }}
            </p>
          </li>
        </ol>
        <p
          v-if="state.inputOrphanCount > (state.inputOrphans?.length ?? 0)"
          class="recovery-hint"
        >
          当前显示前
          {{ state.inputOrphans?.length ?? 0 }} 处；处理后刷新可继续查看。
        </p>
      </details>
      <p
        v-if="state?.legacyTransferProblem"
        class="recovery-error"
        role="alert"
      >
        {{ state.legacyTransferProblem }}
      </p>
      <details v-if="state?.legacyTransferCount" class="retained-sites" open>
        <summary>旧暂存目录（{{ state.legacyTransferCount }} 处）</summary>
        <p class="recovery-hint">
          旧导入与兼容导出文件按整份目录保留。请确认原实例已经退出，再登记并另存核对。
        </p>
        <ol class="recovery-issues">
          <li v-for="transfer in state.legacyTransfers" :key="transfer.name">
            <dl>
              <dt>暂存目录</dt>
              <dd>{{ transfer.directory }}</dd>
              <template v-if="transfer.reviewToken"
                ><dt>文件数量</dt>
                <dd>{{ transfer.fileCount }}</dd>
                <dt>文件大小</dt>
                <dd>
                  {{ (transfer.totalBytes / 1024 / 1024).toFixed(1) }} MB
                </dd></template
              >
            </dl>
            <p v-if="transfer.problem" class="recovery-error">
              {{ transfer.problem }}
            </p>
            <div class="site-actions">
              <el-button
                :disabled="busy || !transfer.reviewToken"
                @click="retainWorkspace(transfer, true)"
                >登记保留</el-button
              >
            </div>
            <p
              v-if="problemSite === transfer.directory && problem"
              class="recovery-error"
              role="alert"
            >
              {{ problem }}
            </p>
          </li>
        </ol>
      </details>
      <p v-if="state?.orphanProblem" class="recovery-error" role="alert">
        {{ state.orphanProblem }}
      </p>
      <details v-if="state?.orphanCount" class="retained-sites" open>
        <summary>遗留工作目录（{{ state.orphanCount }}）</summary>
        <p class="recovery-hint">
          这些目录尚无对应的保留记录。检查文件占用与内容后，可登记保留，再沿另存与核对流程整理。
        </p>
        <p
          v-if="state.orphanCount > (state.orphans?.length ?? 0)"
          class="recovery-hint"
        >
          先显示前 {{ state.orphans?.length ?? 0 }} 处，处理后刷新可继续查看。
        </p>
        <ol class="recovery-issues">
          <li v-for="workspace in state.orphans" :key="workspace.directory">
            <dl>
              <dt>工作目录</dt>
              <dd>{{ workspace.directory }}</dd>
              <dt>文件数量</dt>
              <dd>{{ workspace.fileCount }}</dd>
              <dt>文件大小</dt>
              <dd>{{ (workspace.totalBytes / 1024 / 1024).toFixed(1) }} MB</dd>
            </dl>
            <p v-if="workspace.problem" class="recovery-hint">
              {{ workspace.problem }}
            </p>
            <div class="site-actions">
              <el-button
                :disabled="busy || !workspace.reviewToken"
                @click="retainWorkspace(workspace)"
                >登记保留</el-button
              >
            </div>
            <p
              v-if="problem && problemSite === workspace.directory"
              class="recovery-error"
              role="alert"
            >
              {{ problem }}
            </p>
          </li>
        </ol>
      </details>
      <details
        v-for="group in groups"
        :key="group.title"
        class="retained-sites"
      >
        <summary>{{ group.title }}（{{ group.count }} 处）</summary>
        <p v-if="!group.completed" class="recovery-hint">
          可将已登记的保留内容、暂存及来源记录另存到独立目录，复制后逐项核对。原现场继续保留。
        </p>
        <ol class="recovery-issues">
          <li v-for="site in group.sites" :key="site.siteId">
            <p class="recovery-hint">
              保留于
              {{
                formatDateTime(new Date(site.retainedAt), "yyyy-MM-dd HH:mm:ss")
              }}
            </p>
            <dl>
              <dt v-if="!site.kind">
                {{ group.completed ? "采纳目标" : "当前目标" }}
              </dt>
              <dd v-if="!site.kind">
                {{ site.targetPath }}
              </dd>
              <dt>
                {{
                  site.kind === "import-input"
                    ? "导入暂存目录"
                    : site.kind === "legacy-transfer"
                      ? "旧暂存目录"
                      : site.kind === "orphan-workspace"
                        ? "遗留工作目录"
                        : group.completed
                          ? "原保护区"
                          : "旧内容保护区"
                }}
              </dt>
              <dd>{{ site.backupPath }}</dd>
              <dt v-if="!site.kind">
                {{ group.completed ? "原暂存路径" : "暂存路径" }}
              </dt>
              <dd v-if="!site.kind">
                {{ site.stagePath }}
              </dd>
              <template v-if="site.export">
                <dt>另存位置</dt>
                <dd>{{ site.export.destinationPath }}</dd>
                <dt>副本状态</dt>
                <dd>
                  {{
                    site.export.verifiedAt
                      ? "上次核对于 " +
                        formatDateTime(
                          new Date(site.export.verifiedAt),
                          "yyyy-MM-dd HH:mm:ss"
                        )
                      : "另存已受理，可继续复制与核对"
                  }}
                </dd>
              </template>
              <template v-if="site.cleanup">
                <dt>移交状态</dt>
                <dd>
                  {{
                    site.cleanup.completedAt
                      ? "完成于 " +
                        formatDateTime(
                          new Date(site.cleanup.completedAt),
                          "yyyy-MM-dd HH:mm:ss"
                        )
                      : "清理已确认，可继续处理剩余文件"
                  }}
                </dd>
                <template v-if="site.cleanup.rescuePath"
                  ><dt>
                    {{
                      site.cleanup.phase === "cache"
                        ? "剩余工作副本"
                        : "救援副本"
                    }}
                  </dt>
                  <dd>{{ site.cleanup.rescuePath }}</dd></template
                >
              </template>
              <template v-if="site.storage">
                <dt>工作目录整理</dt>
                <dd>
                  {{
                    site.storage.completedAt
                      ? "完成于 " +
                        formatDateTime(
                          new Date(site.storage.completedAt),
                          "yyyy-MM-dd HH:mm:ss"
                        )
                      : "已整理 " +
                        site.storage.completedWorkspaces +
                        " / " +
                        site.storage.totalWorkspaces +
                        " 份，可继续处理"
                  }}
                </dd>
                <dt>历史工作副本保存目录</dt>
                <dd>{{ site.storage.directory }}</dd>
              </template>
            </dl>
            <div class="site-actions">
              <el-button
                v-if="site.storage"
                :disabled="busy"
                @click="openStorage(site)"
                >打开历史副本目录</el-button
              >
              <el-button
                v-if="group.completed && !site.storage?.completedAt"
                :disabled="busy"
                :loading="busy && cleaningSite === site.siteId"
                @click="tidySite(site)"
                >{{ site.storage ? "继续整理" : "整理工作目录" }}</el-button
              >
              <el-button
                :disabled="busy"
                :loading="busy && exportingSite === site.siteId"
                @click="exportSite(site)"
                >{{
                  site.export
                    ? site.export.verifiedAt
                      ? "核对副本"
                      : "继续另存"
                    : "另存现场"
                }}</el-button
              >
              <template v-if="site.export">
                <el-button :disabled="busy" @click="openExport(site)"
                  >打开副本目录</el-button
                >
                <el-button
                  v-if="!site.cleanup"
                  :disabled="busy"
                  @click="exportSite(site, true)"
                  >另存新副本</el-button
                >
              </template>
              <el-button
                v-if="site.export?.verifiedAt && !group.completed"
                type="warning"
                plain
                :disabled="busy"
                :loading="busy && cleaningSite === site.siteId"
                @click="finishSite(site)"
                >{{ site.cleanup ? "继续清理" : "确认移交并清理" }}</el-button
              >
              <el-button
                v-if="site.cleanup?.rescuePath"
                :disabled="busy"
                @click="openRescue(site)"
                >打开救援目录</el-button
              >
            </div>
            <p
              v-if="problem && problemSite === site.siteId"
              class="export-note recovery-error"
              role="alert"
            >
              {{ problem }}
            </p>
            <p
              v-if="site.export && !site.cleanup"
              class="export-note recovery-hint"
            >
              核对按这次另存受理时的内容检查副本。现场后续有改动时，请另存新副本。
            </p>
          </li>
        </ol>
        <p v-if="group.count > group.sites.length" class="recovery-hint">
          显示最近 {{ group.sites.length }} 处记录。
        </p>
      </details>
    </div>
    <template #footer>
      <el-button :disabled="busy" @click="openDirectory"
        >打开配置目录</el-button
      >
      <el-button
        :loading="busy && !exportingSite && !cleaningSite"
        @click="inspect()"
        >刷新检查</el-button
      >
      <el-button
        v-if="state?.preserveAllowed"
        type="warning"
        plain
        :disabled="busy || !!problem"
        @click="preserve"
        >采纳当前文件</el-button
      >
      <el-button
        v-if="state?.restartRequired"
        type="primary"
        :disabled="busy"
        @click="restart"
        >重启应用</el-button
      >
      <el-button
        v-else
        type="primary"
        :disabled="busy || !state?.retryAllowed || !!problem"
        @click="retry"
        >重新尝试恢复</el-button
      >
    </template>
  </BaseDialog>
</template>
<style scoped>
.recovery-body {
  color: var(--text-color);
}
.recovery-body p {
  margin: 0 0 12px;
}
.recovery-issues {
  margin: 0;
  padding-left: 24px;
}
.recovery-issues li {
  padding: 12px 0;
  border-top: 1px solid var(--border-color);
}
.recovery-issues dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  margin: 0 0 12px;
}
.recovery-issues dt,
.recovery-hint {
  color: var(--text-color-secondary);
}
.recovery-issues dd {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
}
.recovery-body .export-note {
  margin: 10px 0 0;
}
.site-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.site-actions .el-button {
  margin-left: 0;
}
.retained-sites {
  margin-top: 16px;
}
.retained-sites summary {
  margin-bottom: 12px;
  cursor: pointer;
}
.recovery-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
</style>
