import {
  readRecoveryDirectories,
  cleanupLegacyRecoveryFiles,
} from "./repository-archive/recovery-directories";
import { BranchExports, type BranchExportPorts } from "./chat/branch-exports";
import { SessionExports } from "./chat/exports";
import {
  getToolWorkDirectory,
  openWorkspaceDirectory,
} from "../background-runtime/host/tool-work-directory";
import { resolveWorkspaceFile } from "./chat/workspace-file";
import { ChatOutputFiles } from "./chat/output-files";
import { SessionTransfers } from "./chat/transfers";
import { SESSION_BACKUP_MAX_BYTES } from "../shared/chat/session-backup";
import { QUICK_ACTION_IMPORT_MAX_BYTES } from "../shared/runtime/quick-action-transfers";
import { QuickActionTransfers } from "./quick-actions/transfers";
import { createAgentImageAccess } from "./agents/image-access";
import {
  workspaceImageReader,
  workspaceJsonReader,
} from "./agents/workspace-image";
import {
  createAgentImageInspector,
  createImageInfoReader,
} from "./agents/image-inspection";
import { AgentPrivateAssets } from "./agents/private-assets";
import { createCharacterCardFiles } from "./agents/character-card";
import { splitStickerSheet } from "../background-runtime/context/sticker-sheet";
import { createAgentManagementTool } from "./agents/agent-tool";
import { enableQueryFiles } from "./tools/query-files";
import { ImageLibraries } from "./agents/image-libraries";
import { isImageLibrary } from "../shared/agents/library";
import { createAgentAssetTool } from "./agents/asset-library";
import { AgentImports } from "./agents/imports";
import { AgentCopies } from "./agents/copies";
import { AgentPresetAssets } from "./agents/preset-assets";
import { AgentExports } from "./agents/exports";
import { AgentAssetDescriptions } from "./agents/asset-descriptions";
import { AssetDescriptionSettingsRepository } from "./agents/asset-description-settings";
import { AssetManagerSettingsRepository } from "./assets/settings";
import { ApprovalSettingsRepository } from "./tools/approval-settings";
import { JsonDocumentError } from "./storage/json-document";
import { VcpAdminPanel } from "./vcp/admin-panel";
import { TranscriptionSettingsRepository } from "./transcription/settings";
import { RepositoryImportStaging } from "./repository-archive/input-staging";
import {
  REPOSITORY_INPUT_METHODS,
  type RepositoryInputLease,
} from "../shared/runtime/repository-archive";
import {
  RepositorySnapshotLeases,
  validateSnapshotLease,
} from "./repository-archive/leases";
import { DistilleryCookieRepository } from "./web-distillery/cookie-profiles";
import { DistilleryCookieCrypto } from "./web-distillery/cookie-crypto";
import { COOKIE_REPOSITORY_METHODS } from "../shared/web-distillery/cookie-profiles";
import { DistilleryRecipeRepository } from "./web-distillery/recipes";
import { HtmlExtractionError } from "../shared/web-distillery/extraction";
import { DistillerySettingsRepository } from "./web-distillery/settings";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BackendDistilleryExecution } from "./web-distillery/execution";
import { createDistilleryTool } from "./web-distillery/tool";
import { BackendDistilleryCloud } from "./web-distillery/cloud";
import { BackendDistilleryLocal } from "./web-distillery/local";
import { canvasVisualPreview } from "./canvas/visual-preview";
import { VisualPreviews } from "./visual-previews";
import { CanvasFiles } from "./canvas/files";
import { CanvasProjects } from "./canvas/projects";
import { CanvasRuntime } from "./canvas/runtime";
import { createCanvasFileTool } from "./canvas/tool";
import {
  createSkillTools,
  type SkillManagementPorts,
} from "./skills/management";
import { createComfyTool } from "./comfyui/tool";
import { createAssetManagementTool } from "./assets/management";
import type { AssetManagementPort } from "../background-runtime/host/asset-management";
import { createPluginOcrTool } from "./plugins/ocr";
import { createPluginPackageTool } from "./plugins/packages";
import { BackendPluginRuntime } from "./plugins/runtime";
import { PluginManagement } from "./plugins/management";
import {
  PLUGIN_MANAGEMENT_METHODS,
  type PluginSettingsSave,
  type PluginStatesSave,
} from "../shared/runtime/plugins";
import { BackendStartupRuntime } from "./startup/runtime";
import {
  STARTUP_METHODS,
  type StartupEnableCommand,
} from "../shared/runtime/startup";
import { VcpEmoticonIndex } from "./vcp/emoticons";
import { VCP_EMOTICON_METHODS } from "../shared/vcp/emoticons";
import { VcpRuntime, type VcpRuntimePorts } from "./vcp/runtime";
import { VCP_RUNTIME_METHODS } from "../shared/vcp/runtime";
import { VcpSettingsRepository } from "./vcp/settings";
import { BackendVcpTools } from "./vcp/tools";
import { createSubAgentTool } from "./sub-agents/tool";
import type { SubAgentRuntime } from "./sub-agents/runtime";
import { BackendToolApprovalPolicy } from "./tools/approval-policy";
import type { ChannelModelServices } from "../llm-apis/execution/modelServices";
import {
  createKnowledgeTool,
  createBackendKnowledgeScope,
  type BackendKnowledgePorts,
} from "./tools/knowledge";
import { AsyncOperationOwner } from "../utils/asyncOperationOwner";
import { createBackendMacroScope } from "./chat/macros";
import type {
  ToolAgentReference,
  ToolArguments,
} from "../shared/runtime/tools";
import { BackendToolDiscovery } from "./tools/discovery";
import { QuickActionRepository } from "./quick-actions/repository";
import {
  QUICK_ACTION_METHODS,
  type QuickActionMutation,
} from "../shared/runtime/quick-actions";
import { UserProfileRepository } from "./user-profiles/repository";
import {
  USER_PROFILE_REPOSITORY_METHODS,
  type UserProfileRepositoryRpc,
} from "../shared/runtime/user-profiles";
import { ChatToolCycleRuntime } from "./chat/tool-cycle-runtime";
import { createToolTaskWaiter } from "../shared/runtime/tool-client";
import { ChatGenerationSessionRuntime } from "./chat/generation-session-runtime";
import { SessionRepository } from "./chat/repository";
import { SessionChangesEncoder } from "./chat/session-changes";
import {
  SESSION_REPOSITORY_METHODS,
  type SessionRepositoryRpc,
} from "../shared/runtime/sessions";
import { AgentRepository, AgentRepositoryError } from "./agents/repository";
import {
  AGENT_REPOSITORY_METHODS,
  type AgentRepositoryRpc,
} from "../shared/runtime/agents";

import { RepositoryArchives } from "./repository-archive/runtime";
import {
  RepositoryFileTransaction,
  readRepositoryFiles,
  repositoryFileCommitted,
} from "./repository-archive/files";
import { RepositoryAccessScope } from "./repository-archive/access";
import {
  REPOSITORY_ARCHIVE_METHODS,
  REPOSITORY_RECOVERY_METHODS,
  type RepositoryRecoveryStatus,
} from "../shared/runtime/repository-archive";
import { TOOL_RUNTIME_METHODS } from "../shared/runtime/tools";
import type { ToolRuntimeRpc, ToolTaskCursor } from "../shared/runtime/tools";
import type { ContextFilePolicy } from "../background-runtime/host/context-file-policy";
import { createModuleLogger } from "./logging";
import { createStartupTiming } from "../shared/runtime/startup-timing";
import { BackendToolRegistry } from "./tools/registry";
import { BackendToolRuntime } from "./tools/runtime";
import { NodeToolRuntimeStorage } from "./tools/node-storage";
import {
  projectFileTaskAudit,
  FileOperatorSettingsRepository,
} from "./file-operator/settings";
import {
  FILE_OPERATOR_SETTINGS_METHODS,
  type FileOperatorSettingsRpc,
} from "../shared/file-operator/settings";
import { createFileOperatorTool } from "./file-operator/runtime";
import { createFileReader } from "./file-operator/file-access";
import { FileOperationLanes } from "./file-operator/lanes";
import { FileReplacementJournals } from "./file-operator/transfer-journal";
import {
  FileTransferRuntime,
  FILE_TRANSFER_TASK_METHOD,
} from "./file-operator/transfers";
import {
  FILE_TRANSFER_METHODS,
  type FileTransferRpc,
} from "../shared/file-operator/transfers";
import { summarizeFileRequest } from "./file-operator/audit";
import { ProcessExecutionService } from "../background-runtime/host/process-execution";
import { migrateScriptEngines } from "../shared/runtime/process-settings";
import { SkillSettingsRepository } from "./skills/settings";
import {
  createMediaAgentTool,
  type MediaAgentPorts,
} from "./media-generation/tool";
import {
  inspectAssetMedia,
  getAssetMediaPath,
  type AssetMediaPorts,
} from "./file-operator/inspect-media";
import { MediaFileExports } from "./media-generation/file-export";
import {
  cancelMediaTask,
  chatMediaReceipt,
  queryMediaTask,
} from "./media-generation/task-status";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
} from "../shared/runtime/media-generation";
import { createProcessTool } from "./tools/process";
import { createRecallTool, type BackendRecallPorts } from "./tools/recall";
import { ChatContextConfiguration } from "./chat/context-configuration";
import { assertArguments, ToolRuntimeError } from "./tools/types";
/** One backend business owner per Bun process, assembled without a renderer. */
export interface BackendServicesOptions {
  chatSpeed?: () =>
    import("./chat/generation-session-runtime").ChatSpeedPort | undefined;
  root: string;
  appVersion?: string;
  appMode?: VcpRuntimePorts["appMode"];
  loadPolicy?: () => Promise<ContextFilePolicy>;
  publishUserProfilesChanged?: () => void;
  listKnowledgeLibraries?: import("../background-runtime/host/capabilities").BackgroundContextHostCapabilities["listKnowledgeLibraries"];
  knowledge?: Pick<BackendKnowledgePorts, "invoke" | "models">;
  recall?: Pick<BackendRecallPorts, "invoke" | "models">;
  models?: () => ChannelModelServices | undefined;
  subAgents?: () => SubAgentRuntime;
  recycleFile?: import("./file-operator/runtime").FileOperatorPorts["recycle"];
  extractPdfText?: import("./file-operator/runtime").FileOperatorPorts["extractPdfText"];
  defaultFileDirectories?: () => Promise<string[]>;
  skills?: SkillManagementPorts;
  assets?: AssetManagementPort;
  importVcpToolAsset?: VcpRuntimePorts["importToolAsset"];
  mediaAgent?: Omit<
    MediaAgentPorts,
    "settings" | "queryTask" | "cancelTask" | "exports"
  >;
  assetMedia?: AssetMediaPorts;
  fetchResource?: (url: string, init: RequestInit) => Promise<Response>;
  publishVcpSettingsChanged?: () => void;
  publishVcpRuntimeChanged?: () => void;
  publishVcpEmoticonsChanged?: () => void;
  publishToolSettingsChanged?: () => void;
  publishStartupChanged?: () => void;
  publishPluginsChanged?: () => void;
  pluginDevelopmentRoot?: string;
  publishCanvasChanged?: () => void;
  publishVisualPreviewChanged?: () => void;
  canvasTemplateRoot?: string;
  publishCanvasRuntimeChanged?: () => void;
  nativeRuntimeRoot?: string;
  browserCapture?: import("../background-runtime/host/browser").BrowserCapturePort;
  publishDistillerySettingsChanged?: () => void;
  publishDistilleryRecipesChanged?: () => void;
  publishDistilleryCookiesChanged?: () => void;
  publishQuickActionsChanged?: () => void;
  publishTranscriptionSettingsChanged?: () => void;
  publishAssetSettingsChanged?: () => void;
  readExportWorldbooks?: (
    ids: string[],
    signal: AbortSignal
  ) => Promise<import("../shared/worldbook/types").STWorldbook[]>;
  agentAssetPorts?: Pick<
    import("../background-runtime/assets/types").AssetStoragePorts,
    "trashItem" | "inspectMedia"
  >;
  importWorldbooks?: Pick<
    import("./worldbooks/repository").WorldbooksRepository,
    "importMany"
  >;
  agentPresetRoot?: string;
  publishAgentsChanged?: () => void;
  publishSessionsImported?: () => void;
  readExportProfiles?: () => Promise<
    import("../shared/chat/session-reading").ExportProfile[]
  >;
  branchExportPorts?: Pick<BranchExportPorts, "preview" | "readAttachments">;
}
export class BackendServices {
  private readonly root: string;
  private fileReplacements?: FileReplacementJournals;
  readonly distillery?: BackendDistilleryLocal;
  readonly distilleryCloud: BackendDistilleryCloud;
  readonly distilleryExecution: BackendDistilleryExecution;
  readonly distillerySettings: DistillerySettingsRepository;
  readonly assetDescriptionSettings: AssetDescriptionSettingsRepository;
  readonly assetDescriptions: AgentAssetDescriptions;
  readonly assetSettings: AssetManagerSettingsRepository;
  readonly approvalSettings: ApprovalSettingsRepository;
  readonly toolApprovalPolicy: BackendToolApprovalPolicy;
  readonly transcriptionSettings: TranscriptionSettingsRepository;
  readonly distilleryRecipes: DistilleryRecipeRepository;
  readonly distilleryCookies: DistilleryCookieRepository;
  readonly startup: BackendStartupRuntime;
  readonly plugins: PluginManagement;
  readonly pluginRuntime: BackendPluginRuntime;
  readonly fileSettings: FileOperatorSettingsRepository;
  fileTransfers: FileTransferRuntime;
  readonly vcpEmoticons: VcpEmoticonIndex;
  readonly vcpRuntime: VcpRuntime;
  readonly vcpSettings: VcpSettingsRepository;
  readonly vcpAdminPanel = new VcpAdminPanel();
  readonly vcpTools: BackendVcpTools;
  readonly sessions: SessionRepository;
  private readonly sessionChanges = new SessionChangesEncoder();
  readonly chatSessions: ChatGenerationSessionRuntime;
  readonly chatTools: ChatToolCycleRuntime;
  readonly visualPreviews: VisualPreviews;
  private canvasFiles?: CanvasFiles;
  readonly imageLibraries: ImageLibraries;
  readonly userProfiles: UserProfileRepository;
  readonly quickActions: QuickActionRepository;
  readonly agents: AgentRepository;
  readonly registry: BackendToolRegistry;
  readonly tools: BackendToolRuntime;
  readonly repositoryArchives: RepositoryArchives;
  private readonly repositoryInputs: RepositoryImportStaging;
  readonly discovery: BackendToolDiscovery;
  private ready: Promise<void>;
  private filePreparation: Promise<void>;
  private fileStartupFailed = false;
  private pluginPreparation = Promise.resolve();
  private readonly repositoryAccess = new RepositoryAccessScope();
  private readonly repositoryFiles: RepositoryFileTransaction;

  private contextLifetime = new AbortController();
  private macroOwner = new AsyncOperationOwner(this.contextLifetime.signal);
  private contextScopes = new Set<() => Promise<void>>();
  private listKnowledgeLibraries?: import("../background-runtime/host/capabilities").BackgroundContextHostCapabilities["listKnowledgeLibraries"];
  private knowledge?: Pick<BackendKnowledgePorts, "invoke" | "models">;
  private subAgents?: () => SubAgentRuntime;
  constructor(options: BackendServicesOptions) {
    this.root = options.root;
    const visualPreviews = (this.visualPreviews = new VisualPreviews(
      options.publishVisualPreviewChanged
    ));
    const {
      root,
      loadPolicy,
      publishUserProfilesChanged,
      listKnowledgeLibraries,
      knowledge,
      recall,
      models,
      subAgents,
      recycleFile,
      extractPdfText,
      defaultFileDirectories,
      skills,
      assets,
      mediaAgent,
      assetMedia,
      fetchResource,
      publishVcpSettingsChanged,
      publishVcpRuntimeChanged,
      publishVcpEmoticonsChanged,
      publishToolSettingsChanged,
      publishStartupChanged,
      publishPluginsChanged,
      pluginDevelopmentRoot,
      publishCanvasChanged,
      canvasTemplateRoot,
      publishCanvasRuntimeChanged,
      nativeRuntimeRoot,
      browserCapture,
      publishDistillerySettingsChanged,
      publishDistilleryRecipesChanged,
      publishDistilleryCookiesChanged,
      publishQuickActionsChanged,
      publishTranscriptionSettingsChanged,
      publishAssetSettingsChanged,
      readExportWorldbooks,
      agentAssetPorts,
      importWorldbooks,
      agentPresetRoot,
      publishAgentsChanged,
      publishSessionsImported,
      readExportProfiles = async () => [],
      branchExportPorts,
    } = options;
    this.listKnowledgeLibraries = listKnowledgeLibraries;
    this.knowledge = knowledge;
    this.subAgents = subAgents;
    this.assetSettings = new AssetManagerSettingsRepository(
      root,
      publishAssetSettingsChanged
    );
    this.approvalSettings = new ApprovalSettingsRepository(
      root,
      publishToolSettingsChanged
    );
    this.assetDescriptionSettings = new AssetDescriptionSettingsRepository(
      root,
      publishToolSettingsChanged
    );
    this.transcriptionSettings = new TranscriptionSettingsRepository(
      root,
      publishTranscriptionSettingsChanged
    );
    const assetDescriptions = (this.assetDescriptions =
      new AgentAssetDescriptions(
        root,
        nativeRuntimeRoot ?? root,
        models ?? (() => undefined),
        this.assetDescriptionSettings,
        this.transcriptionSettings
      ));
    const credentialCrypto = new DistilleryCookieCrypto(
      undefined,
      undefined,
      nativeRuntimeRoot
    );
    this.distilleryCookies = new DistilleryCookieRepository(
      root,
      publishDistilleryCookiesChanged,
      credentialCrypto
    );
    this.distilleryRecipes = new DistilleryRecipeRepository(
      root,
      publishDistilleryRecipesChanged
    );
    this.distillerySettings = new DistillerySettingsRepository(
      root,
      publishDistillerySettingsChanged
    );
    if (nativeRuntimeRoot)
      this.distillery = BackendDistilleryLocal.create(
        root,
        nativeRuntimeRoot,
        browserCapture
      );
    this.distilleryCloud = new BackendDistilleryCloud({
      readConfig: async () => (await this.distillerySettings.read()).config,
      models: () => models?.(),
      fetchRaw: this.distillery?.fetchRaw.bind(this.distillery),
    });
    const distilleryExecution = (this.distilleryExecution =
      new BackendDistilleryExecution({
        readConfig: async () => (await this.distillerySettings.read()).config,
        recipes: this.distilleryRecipes,
        cookies: this.distilleryCookies,
        local: this.distillery,
        cloud: this.distilleryCloud,
      }));
    const plugins = (this.plugins = new PluginManagement(
      root,
      pluginDevelopmentRoot,
      (refreshRuntime = true) => {
        try {
          publishPluginsChanged?.();
        } finally {
          if (refreshRuntime)
            void Promise.resolve()
              .then(() => this.pluginRuntime?.refresh())
              .catch(() => {});
        }
      },
      recycleFile
    ));
    this.vcpSettings = new VcpSettingsRepository(root, () => {
      try {
        publishVcpSettingsChanged?.();
      } finally {
        void this.vcpRuntime?.settingsChanged();
        void this.vcpEmoticons?.settingsChanged();
      }
    });
    this.fileSettings = new FileOperatorSettingsRepository(
      root,
      defaultFileDirectories
    );
    const fileTransfers = (this.fileTransfers = new FileTransferRuntime(
      root,
      async () => (await this.fileSettings.read()).config
    ));
    const sessions = (this.sessions = new SessionRepository(root, (id) =>
      this.imageLibraries.viewer(id)
    ));
    const quickActions = (this.quickActions = new QuickActionRepository(
      root,
      publishQuickActionsChanged
    ));
    this.userProfiles = new UserProfileRepository(
      root,
      publishUserProfilesChanged
    );
    const agents = (this.agents = new AgentRepository(
      root,
      publishAgentsChanged
    ));
    const libraries = (this.imageLibraries = new ImageLibraries(
      root,
      agents,
      this.userProfiles,
      publishUserProfilesChanged,
      agentAssetPorts ? (file) => agentAssetPorts.trashItem(file) : undefined
    ));
    const registry = (this.registry = new BackendToolRegistry(
      createModuleLogger("backend/tools")
    ));
    const pluginRuntime = (this.pluginRuntime = new BackendPluginRuntime(
      root,
      this.plugins,
      registry,
      publishPluginsChanged
    ));
    this.toolApprovalPolicy = new BackendToolApprovalPolicy(
      root,
      models ?? (() => undefined),
      this.approvalSettings
    );
    const tools = (this.tools = new BackendToolRuntime(
      this.registry,
      new NodeToolRuntimeStorage(root),
      this.agents,
      this.toolApprovalPolicy,
      publishToolSettingsChanged,
      (task) =>
        !!task.owner &&
        this.chatSessions.usesToolResults(task.owner.generationId),
      (id) => visualPreviews.run(id)
    ));
    const repositoryInputs = (this.repositoryInputs =
      new RepositoryImportStaging(root));
    const repositoryArchives = (this.repositoryArchives =
      new RepositoryArchives(
        sessions,
        tools,
        async () => {
          await this.ready;
          await this.pluginPreparation;
          await this.subAgents?.().checkpoint();
        },
        (action) => this.chatSessions.withRepositoryRestore(action),
        async () => {
          await this.chatSessions.reconcile();
          await this.subAgents?.().reconcile();
        },
        undefined,
        new RepositorySnapshotLeases(root)
      ));
    repositoryArchives.setMaintenanceScope((action) =>
      this.subAgents
        ? this.subAgents().withStorageMaintenance(action)
        : action()
    );
    repositoryArchives.setInputScope((command, action) =>
      repositoryInputs.use(command, action)
    );
    repositoryArchives.setInputValidation(async (command) => {
      await this.repositoryInputs.verify(command);
    });
    repositoryArchives.setImportScope(async (action) => {
      try {
        return await this.repositoryAccess.restore(async () => {
          try {
            return await action();
          } finally {
            agents.invalidateAfterRestore();
          }
        });
      } finally {
        // Notify after restore admission is released, including a replay or repaired rollback.
        try {
          publishAgentsChanged?.();
        } catch {
          // Committed restoration remains authoritative.
        }
      }
    });
    const repositoryFiles = (this.repositoryFiles =
      new RepositoryFileTransaction(root, (operationId) =>
        repositoryFileCommitted(root, operationId)
      ));
    repositoryArchives.setFileRestore(async (command, commit) => {
      const files = await readRepositoryFiles(root, command.files);
      const result = await repositoryFiles.run(
        command.operationId,
        files,
        command.merge,
        (counts) =>
          commit(
            counts,
            files.map((file) => file.relative)
          )
      );
      return {
        ...result.value,
        fileCount: result.fileCount,
        mergedCount: result.mergedCount,
      };
    });
    this.vcpTools = new BackendVcpTools(root, tools);
    const vcpRuntime = (this.vcpRuntime = new VcpRuntime(root, {
      settings: this.vcpSettings,
      loadFilePolicy:
        loadPolicy ?? (async () => (await this.fileSettings.read()).config),
      importToolAsset: options.importVcpToolAsset,
      appVersion: options.appVersion,
      appMode: options.appMode,
      registry,
      tools,
      call: (method, payload) => this.call(method, payload),
      submitCallback: (command, callback) =>
        this.vcpTools.submit(command, callback),
      changed: publishVcpRuntimeChanged,
      autoConnect: () => this.startup.isEnabled("vcp-connector"),
    }));
    this.startup = new BackendStartupRuntime(
      root,
      [
        {
          id: "vcp-connector",
          label: "VCP 自动连接",
          description: "应用启动时连接已配置的 VCP 服务",
          run: (signal) => vcpRuntime.connectAtStartup(signal),
        },
      ],
      publishStartupChanged
    );
    this.vcpEmoticons = new VcpEmoticonIndex(
      root,
      this.vcpSettings,
      publishVcpEmoticonsChanged
    );
    repositoryArchives.registerRestoreScope((action) =>
      this.pluginRuntime.withRepositoryRestore(action)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.pluginRuntime.archiveScope(action, mode === "restore"),
      (paths) => this.plugins.validateArchive(paths)
    );
    repositoryArchives.registerRestoreScope((action) =>
      this.startup.withRepositoryRestore(() =>
        this.vcpRuntime.withRepositoryRestore(action)
      )
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.startup.archiveScope(
          () =>
            this.vcpSettings.archiveScope(
              () =>
                this.vcpRuntime.archiveScope(
                  () =>
                    this.vcpEmoticons.archiveScope(action, mode === "restore"),
                  mode === "restore"
                ),
              mode === "restore"
            ),
          mode === "restore"
        ),
      async (paths) => {
        await this.startup.validateArchive(paths);
        await this.vcpSettings.validateArchive(paths);
        await this.vcpRuntime.history.validateArchive(paths);
        await this.vcpEmoticons.validateArchive(paths);
      }
    );
    repositoryArchives.registerRestoreScope((action) =>
      this.distilleryExecution.withRepositoryRestore(() =>
        this.distilleryCloud.withRepositoryRestore(() =>
          this.distilleryCookies.withRepositoryRestore(() =>
            this.distillery
              ? this.distillery.withRepositoryRestore(action)
              : action()
          )
        )
      )
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.distillerySettings.archiveScope(
          () =>
            this.distilleryRecipes.archiveScope(
              () =>
                this.distilleryCookies.archiveScope(action, mode === "restore"),
              mode === "restore"
            ),
          mode === "restore"
        ),
      async (paths) => {
        await this.distillerySettings.validateArchive(paths);
        await this.distilleryRecipes.validateArchive(paths);
        await this.distilleryCookies.validateArchive(paths);
      }
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.quickActions.archiveScope(action, mode === "restore"),
      (paths) => this.quickActions.validateArchive(paths)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.transcriptionSettings.archiveScope(action, mode === "restore"),
      (paths) => this.transcriptionSettings.validateArchive(paths)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.approvalSettings.archiveScope(action, mode === "restore"),
      (paths) => this.approvalSettings.validateArchive(paths)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.assetSettings.archiveScope(action, mode === "restore"),
      (paths) => this.assetSettings.validateArchive(paths)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.assetDescriptionSettings.archiveScope(action, mode === "restore"),
      (paths) => this.assetDescriptionSettings.validateArchive(paths)
    );
    repositoryArchives.registerFileScope(
      (action, mode) =>
        this.fileSettings.archiveScope(action, mode === "restore"),
      (paths) => this.fileSettings.validateArchive(paths)
    );
    this.discovery = new BackendToolDiscovery(
      this.agents,
      registry,
      tools,
      subAgents ? () => subAgents().listAgents() : undefined
    );
    const startupTiming = createStartupTiming();
    const startupLogger = createModuleLogger("backend/startup");
    const filePreparation = (this.filePreparation = startupTiming
      .measure("configurationFileRecovery", () => repositoryFiles.initialize())
      .catch((error) => {
        this.fileStartupFailed = true;
        throw error;
      }));
    this.ready = (async () => {
      await filePreparation;
      await startupTiming.measure("pluginPackageRecovery", () =>
        plugins.packageStore.initialize()
      );
      await startupTiming.measure("chatRepositoryAndGenerationRecovery", () =>
        sessions.generations.recover()
      );
      const replacementJournals = (this.fileReplacements =
        new FileReplacementJournals(root));
      const fileRecoveries = await startupTiming.measure(
        "fileTaskRecovery",
        () => replacementJournals.recover()
      );
      const summarizeFile = async (args: Readonly<ToolArguments>) =>
        (await this.fileSettings.read()).config.enableAuditLog
          ? summarizeFileRequest(args)
          : null;
      const privateAssets = new AgentPrivateAssets(
        root,
        agentAssetPorts,
        replacementJournals,
        (id) => agents.heldFiles(id)
      );
      await startupTiming.measure("agentAssetStaging", () =>
        privateAssets.initializeInputs()
      );
      libraries.start();
      const images = createAgentImageAccess((id) => libraries.viewer(id), {
        readImage: (id, entry, signal) =>
          (isImageLibrary(id) ? libraries : privateAssets).readImage(
            id,
            entry,
            signal
          ),
      });
      const workspacePolicy =
        loadPolicy ?? (async () => (await this.fileSettings.read()).config);
      const readWorkspaceImage = workspaceImageReader(root, workspacePolicy);
      const imageInfo = createImageInfoReader(nativeRuntimeRoot);
      const inspectImage = createAgentImageInspector({
        readWorkspaceImage,
        runtimeRoot: nativeRuntimeRoot,
        media: assetMedia,
        previews: visualPreviews,
        images,
        models,
        generation: (id) => sessions.generations.get(id),
        chatSettings: assetMedia?.chatSettings,
      });
      const fileLanes = new FileOperationLanes();
      const fileTool = createFileOperatorTool(root, {
        lanes: fileLanes,
        agentImages: images.readPreview,
        ...(visualPreviews.available && {
          renderPreview: {
            ...visualPreviews.chat(assetMedia, images.recheck),
            readAgentImage: images.readPreview,
          },
        }),
        replacementJournals,
        loadPolicy,
        recycle: recycleFile,
        extractPdfText,
        summarizeRequest: (_method, args) => summarizeFile(args),
      });
      if (assetMedia)
        fileTool.methods.push(
          ...[
            inspectAssetMedia(assetMedia, inspectImage, imageInfo),
            getAssetMediaPath(assetMedia),
          ].map((method) => ({
            ...method,
            summarizeRequest: summarizeFile,
          }))
        );
      fileTool.methods.push({
        ...fileTransfers.method,
        invoke: (args, context) =>
          this.fileTransfers.method.invoke(args, context),
        summarizeRequest: summarizeFile,
      });
      const initializeFiles = fileTool.initialize;
      fileTool.initialize = async (scope) => {
        this.fileTransfers = new FileTransferRuntime(
          root,
          async () => (await this.fileSettings.read()).config
        );
        await initializeFiles?.(scope);
      };
      const disposeFiles = fileTool.dispose;
      fileTool.dispose = async () => {
        try {
          await this.fileTransfers.close();
        } finally {
          await disposeFiles?.();
        }
      };
      const canvasFiles = new CanvasFiles(root, publishCanvasChanged);
      this.canvasFiles = canvasFiles;
      const canvasProjects = new CanvasProjects(
        root,
        canvasFiles,
        canvasTemplateRoot,
        publishCanvasChanged
      );
      const canvasRuntime = new CanvasRuntime(
        root,
        canvasFiles,
        publishCanvasRuntimeChanged
      );
      repositoryArchives.registerDomains(
        canvasFiles.repositoryDomain(),
        canvasProjects.repositoryDomain(),
        canvasRuntime.repositoryDomain()
      );
      repositoryArchives.registerFileScope((action) =>
        canvasRuntime.archiveScope(() => canvasFiles.archiveScope(action))
      );
      const imports = new AgentImports(
        agents,
        privateAssets,
        importWorldbooks,
        () => libraries.identities()
      );
      const chatOutputs = new ChatOutputFiles(root, sessions);
      await startupTiming.measure("chatOutputStaging", () =>
        chatOutputs.initializeInputs()
      );
      const processExecution = new ProcessExecutionService();
      const definitions = [
        new BranchExports(root, sessions, {
          getAgent: (id) => libraries.viewer(id),
          getUser: (id) => this.userProfiles.get(id),
          profiles: readExportProfiles,
          preview: (command, signal) => {
            if (!branchExportPorts)
              throw new ToolRuntimeError(
                "RUNTIME_UNAVAILABLE",
                "上下文服务尚未就绪，请稍后重试"
              );
            return branchExportPorts.preview(command, signal);
          },
          readAttachments: (command, signal) => {
            if (!branchExportPorts)
              throw new ToolRuntimeError(
                "RUNTIME_UNAVAILABLE",
                "附件服务尚未就绪，请稍后重试"
              );
            return branchExportPorts.readAttachments(command, signal);
          },
        }).tool(),
        new SessionExports(root, sessions, readExportProfiles, (id) =>
          libraries.viewer(id)
        ).tool(),
        chatOutputs.tool(),
        new SessionTransfers(
          root,
          sessions,
          createFileReader(root, async () => {
            const policy = loadPolicy
              ? await loadPolicy()
              : (await this.fileSettings.read()).config;
            return {
              ...policy,
              maxFileSize: Math.min(
                policy.maxFileSize ?? SESSION_BACKUP_MAX_BYTES,
                SESSION_BACKUP_MAX_BYTES
              ),
            };
          }),
          async (ids) => {
            try {
              await Promise.all(
                ids.map((id) => this.chatSessions.reconcile(id))
              );
            } finally {
              publishSessionsImported?.();
            }
          }
        ).tool(),
        new QuickActionTransfers(
          root,
          quickActions,
          createFileReader(root, async () => {
            const policy = loadPolicy
              ? await loadPolicy()
              : (await this.fileSettings.read()).config;
            return {
              ...policy,
              maxFileSize: Math.min(
                policy.maxFileSize ?? QUICK_ACTION_IMPORT_MAX_BYTES,
                QUICK_ACTION_IMPORT_MAX_BYTES
              ),
            };
          })
        ).tool(),
        assetDescriptions.tool(),
        enableQueryFiles(
          createAgentAssetTool({
            libraries,
            readWorkspaceImage,
            readWorkspaceJson: workspaceJsonReader(root, workspacePolicy),
            agents,
            assets: privateAssets,
            readImage: mediaAgent?.readReferenceImage,
          }),
          registry
        ),
        createAgentManagementTool({
          splitSheet: nativeRuntimeRoot
            ? (bytes, request, signal) =>
                splitStickerSheet(nativeRuntimeRoot, bytes, request, signal)
            : undefined,
          imports,
          assetMedia,
          fetchResource,
          agents,
          assets: privateAssets,
          registry,
          files: createCharacterCardFiles(root, workspacePolicy, fileLanes),
          profiles: async (signal) => {
            signal.throwIfAborted();
            if (!mediaAgent) return readExportProfiles();
            return (await mediaAgent.profiles(signal))
              .filter((profile) => profile.enabled)
              .map(({ id, name, models }) => ({
                id,
                name,
                models: models.map(({ id, name }) => ({ id, name })),
              }));
          },
          readImage: mediaAgent?.readReferenceImage,
        }),
        imports.tool(),
        new AgentCopies(root, agents, privateAssets).tool(),
        new AgentPresetAssets(
          root,
          agents,
          privateAssets,
          agentPresetRoot
        ).tool(),
        new AgentExports(
          root,
          agents,
          readExportWorldbooks ??
            (async () => {
              throw Error("世界书服务暂未就绪，请稍后重试");
            }),
          nativeRuntimeRoot ?? root,
          undefined,
          () => libraries.identities()
        ).tool(),
        createProcessTool(root, replacementJournals, processExecution),
        enableQueryFiles(createDistilleryTool(distilleryExecution), registry),
        createPluginPackageTool(root, plugins, pluginRuntime, recycleFile),
        createPluginOcrTool(plugins, pluginRuntime, registry),
        ...(skills
          ? createSkillTools(root, {
              ...skills,
              processExecution,
              processSettings: async () =>
                (await tools.getToolSettings("process")).settings,
            })
          : []),
        ...(assets ? [createAssetManagementTool(assets, root)] : []),
        ...(assets && mediaAgent
          ? [
              createComfyTool(root, {
                agent: {
                  images,
                  imageInfo,
                  resolveAssetPath: mediaAgent.resolveAssetPath,
                  policy:
                    loadPolicy ??
                    (async () => (await this.fileSettings.read()).config),
                  async returnImages(id) {
                    const agent = await agents.get(id);
                    const override =
                      agent?.toolCallConfig?.toolSettings?.[
                        MEDIA_AGENT_TOOL_ID
                      ]?.[MEDIA_AGENT_IMAGE_RETURN_SETTING];
                    return (
                      (override ??
                        (await tools.getToolSettings(MEDIA_AGENT_TOOL_ID))
                          .settings[MEDIA_AGENT_IMAGE_RETURN_SETTING]) !== false
                    );
                  },
                },
                credentialCrypto,
                assets,
                readImage: mediaAgent.readReferenceImage,
                capturePage: this.distillery?.captureLocalPage.bind(
                  this.distillery
                ),
              }),
            ]
          : []),
        ...(mediaAgent
          ? [
              createMediaAgentTool({
                ...mediaAgent,
                imageInfo,
                readWorkspaceImage,
                agentImages: images.read,
                generate: (options, kind, context, check) =>
                  mediaAgent.generate(
                    options,
                    kind,
                    context,
                    images.guard(context, check)
                  ),
                exports: new MediaFileExports(
                  root,
                  loadPolicy ??
                    (async () => (await this.fileSettings.read()).config),
                  replacementJournals,
                  mediaAgent.resolveAssetPath
                ),
                queryTask: (id, context) => queryMediaTask(tools, id, context),
                cancelTask: (id, context) =>
                  cancelMediaTask(tools, id, context),
                settings: async () =>
                  (await tools.getToolSettings(MEDIA_AGENT_TOOL_ID)).settings,
              }),
            ]
          : []),
        enableQueryFiles(fileTool, registry),
        createCanvasFileTool(
          canvasFiles,
          canvasProjects,
          canvasRuntime,
          visualPreviews.available
            ? [canvasVisualPreview(canvasFiles, visualPreviews)]
            : [],
          (id) => {
            const run = visualPreviews.run(id);
            if (run) run.editedCanvas = true;
          }
        ),
        vcpRuntime.approvalTool,
        ...(subAgents ? [createSubAgentTool(subAgents)] : []),
        ...(recall
          ? [
              createRecallTool({
                ...recall,
                configuration: new ChatContextConfiguration(root),
              }),
            ]
          : []),
        ...(knowledge && listKnowledgeLibraries
          ? [
              createKnowledgeTool({
                ...knowledge,
                listLibraries: listKnowledgeLibraries,
              }),
            ]
          : []),
      ];
      await startupTiming.measure("toolRegistration", () =>
        registry.register(...definitions)
      );
      await startupTiming.measure("toolRuntimeRecovery", () =>
        tools.initialize()
      );
      if (skills) {
        const legacy = new SkillSettingsRepository(root);
        try {
          const { config } = await legacy.read();
          const snapshot = await tools.getToolSettings("process");
          const settings = migrateScriptEngines(
            snapshot.settings,
            config.runtimeSettings
          );
          if (
            Object.keys(settings).length !==
            Object.keys(snapshot.settings).length
          )
            await tools.saveToolSettings({
              toolId: "process",
              settings,
              expectedRevision: snapshot.revision,
              schemaRevision: snapshot.schemaRevision,
            });
        } catch (error) {
          createModuleLogger("backend/skills").warn(
            "无法迁移脚本引擎设置",
            error
          );
        } finally {
          await legacy.shutdown();
        }
      }

      for (const recovery of fileRecoveries) {
        if (await tools.recordFileRecovery(recovery.taskId, recovery.error))
          await replacementJournals.acknowledge(recovery.id);
      }
      await startupTiming.measure("configurationSnapshotCleanup", () =>
        repositoryArchives.initialize()
      );
      await startupTiming.measure("configurationImportCleanup", () =>
        repositoryInputs.initialize()
      );
      await agents.watchFiles((action) => this.withRepositoryAccess(action));
      // Core APIs become available while plugin initialization runs under its own lifetime.
      this.pluginPreparation = pluginRuntime.refresh().then(
        () => {},
        () => {}
      );
    })();
    const logStartupTiming = (status: "ready" | "failed") =>
      startupLogger.info(
        "后台服务启动耗时",
        JSON.stringify({ status, ...startupTiming.summary() })
      );
    void this.ready.then(
      () => logStartupTiming("ready"),
      () => logStartupTiming("failed")
    );
    this.chatTools = new ChatToolCycleRuntime(
      tools,
      registry,
      createToolTaskWaiter({
        read: async (id, cursor) => {
          const read = await this.withRepositoryAccess(() =>
            tools.read(id, cursor)
          );
          return { ...read, snapshot: chatMediaReceipt(read.snapshot) };
        },
        resolveApproval: (input) =>
          this.withRepositoryAccess(() => tools.resolveApproval(input)),
        wait: (task, cursor, signal) =>
          tools.waitForChange(task.id, cursor, signal),
      }),
      () => this.ready
    );
    void this.ready
      .then(async () => {
        await this.vcpRuntime.start();
        await this.startup.start();
      })
      .catch((error) => startupLogger.error("启动项执行未完成", error));
    void this.ready.then(() => this.vcpEmoticons.start()).catch(() => {});
    this.chatSessions = new ChatGenerationSessionRuntime(
      sessions,
      () => this.ready,
      options.chatSpeed
    );
  }
  initialize() {
    return this.ready;
  }
  async createKnowledgeScope(signal: AbortSignal) {
    await this.ready;
    const combined = AbortSignal.any([this.contextLifetime.signal, signal]);
    combined.throwIfAborted();
    if (!this.knowledge || !this.listKnowledgeLibraries)
      throw new ToolRuntimeError(
        "KNOWLEDGE_UNAVAILABLE",
        "知识库服务尚未连接，请重启应用后重试"
      );
    const scope = createBackendKnowledgeScope(
      { ...this.knowledge, listLibraries: this.listKnowledgeLibraries },
      combined
    );
    const dispose = async () => {
      await scope.dispose();
      this.contextScopes.delete(dispose);
    };
    this.contextScopes.add(dispose);
    return { ...scope, dispose };
  }
  createAgentMacroScope(
    reference: ToolAgentReference,
    signal?: AbortSignal,
    themeVariables?: Record<string, string>,
    relayProfileId?: string
  ) {
    return this.macroOwner.run(async () => {
      const lifetime = new AbortController();
      const combined = AbortSignal.any([
        this.contextLifetime.signal,
        lifetime.signal,
        ...(signal ? [signal] : []),
      ]);
      combined.throwIfAborted();
      await this.ready;
      const discovery = await this.discovery.createScope(reference, combined);
      const userProfile = relayProfileId
        ? await this.userProfiles.get(relayProfileId)
        : await this.userProfiles.resolve(discovery.agent.userProfileId);
      if (relayProfileId && (!userProfile || userProfile.enabled === false)) {
        lifetime.abort();
        throw new ToolRuntimeError(
          "RELAY_PROFILE_UNAVAILABLE",
          "接力用户档案已删除或停用"
        );
      }
      combined.throwIfAborted();
      const logger = createModuleLogger("backend/chat/macros");
      const scope = createBackendMacroScope({
        discovery,
        getAssetAgent: (id) => this.agents.get(id),
        workspacePath: (id) => getToolWorkDirectory(this.root, id),
        themeVariables,
        listKnowledgeLibraries: this.listKnowledgeLibraries,
        userProfile,
        signal: combined,
        logger,
        errorHandler: {
          handle(error) {
            logger.error("宏处理失败", error);
          },
        },
      });
      const dispose = async () => {
        lifetime.abort();
        await scope.dispose();
        this.contextScopes.delete(dispose);
      };
      this.contextScopes.add(dispose);
      return {
        ...scope,
        getToolDefinitions: discovery.getToolDefinitions,
        getKnownToolMethods: discovery.getKnownToolMethods,
        setVisualPreview: discovery.setVisualPreview,
        agent: structuredClone(discovery.agent),
        userProfile: userProfile ? structuredClone(userProfile) : undefined,
        dispose,
      };
    });
  }
  async finishCanvasDrafts(id: string) {
    const run = this.visualPreviews.run(id);
    return run?.editedCanvas && this.canvasFiles
      ? this.canvasFiles.finishDrafts(run.owner, id)
      : [];
  }
  private async afterSessionCommit<T>(
    operation: Promise<T>,
    sessionId?: string
  ): Promise<T> {
    const result = await operation;
    await this.chatSessions.reconcile(sessionId);
    return result;
  }
  async call(method: string, payload: unknown): Promise<unknown> {
    // Import owns admission through native file extraction; its finish/release RPCs must stay reachable.
    if (
      (REPOSITORY_ARCHIVE_METHODS as readonly string[]).includes(method) ||
      method === "sessions.importRepository"
    )
      return this.dispatch(method, payload);
    return this.withRepositoryAccess(() => this.dispatch(method, payload));
  }
  /** Shared admission for file owners assembled by the outer Worker runtime. */
  withRepositoryAccess<T>(action: () => T | Promise<T>): Promise<T> {
    return this.repositoryAccess.run(async () => {
      await this.ready;
      this.repositoryFiles.assertAvailable();
      return action();
    });
  }
  private async dispatch(method: string, payload: unknown): Promise<unknown> {
    if (method === "repositories.readStorage") {
      if (payload !== null)
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "数据库占用查询参数无效"
        );
      return this.withRepositoryAccess(() =>
        this.repositoryArchives.storageUsage()
      );
    }
    if (method === "repositories.compactStorage") {
      assertArguments(payload);
      if (Object.keys(payload).length !== 1 || typeof payload.key !== "string")
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请选择需要整理的数据库"
        );
      await this.ready;
      this.repositoryFiles.assertAvailable();
      return this.repositoryArchives.compactStorage(
        payload.key as import("../shared/runtime/repository-storage").RepositoryStorageKey
      );
    }
    if ((REPOSITORY_INPUT_METHODS as readonly string[]).includes(method)) {
      assertArguments(payload);
      if (method === "repositories.beginInput") {
        if (
          Object.keys(payload).length !== 2 ||
          typeof payload.operationId !== "string" ||
          typeof payload.pid !== "number"
        )
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "导入暂存参数无效");
        return this.withRepositoryAccess(async () => {
          return this.repositoryInputs.begin(
            payload.operationId as string,
            payload.pid as number
          );
        });
      }
      if (
        Object.keys(payload).length !== 3 ||
        typeof payload.operationId !== "string" ||
        typeof payload.owner !== "string" ||
        typeof payload.directory !== "string"
      )
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "导入暂存凭据无效");
      const lease = payload as unknown as RepositoryInputLease;
      if (method === "repositories.sealInput")
        return this.withRepositoryAccess(async () => {
          return this.repositoryInputs.seal(lease);
        });
      await this.repositoryArchives
        .finishImport(lease.operationId)
        .catch(() => {});
      return this.repositoryAccess.restore(async () => {
        await this.filePreparation.catch(() => {});
        return this.repositoryInputs.release(lease);
      });
    }
    if ((REPOSITORY_RECOVERY_METHODS as readonly string[]).includes(method)) {
      if (payload !== null)
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "配置恢复检查无需参数");
      await this.filePreparation.catch(() => {});
      return this.repositoryAccess.restore(async () => {
        if (method === "repositories.retryRecovery") {
          if (!this.fileStartupFailed)
            throw new ToolRuntimeError(
              "REPOSITORY_RECOVERY_RESTART_REQUIRED",
              "请先重启应用，再处理配置恢复现场"
            );
          await this.repositoryFiles.retryRecovery();
        }
        let problem: string | undefined;
        if (method === "repositories.cleanupRecovery") {
          try {
            await this.repositoryInputs.cleanup();
            await this.repositoryFiles.clearLegacyRecovery();
            await cleanupLegacyRecoveryFiles(this.root);
          } catch (error) {
            problem =
              error instanceof Error
                ? error.message
                : "清理未完成，请打开文件夹检查后重试";
          }
        }
        const issues = await this.repositoryFiles.inspectRecovery();
        let inputs: import("../shared/runtime/repository-archive").RepositoryInputStatus[] =
          [];
        try {
          inputs = await this.repositoryInputs.status();
        } catch {
          problem = "导入暂存记录暂时无法检查，请打开配置目录查看后重试";
        }
        return {
          directories: await readRecoveryDirectories(this.root, inputs),
          issues: issues.slice(0, 64),
          retryAllowed:
            this.fileStartupFailed && issues.some((issue) => issue.retryable),
          restartRequired: this.fileStartupFailed
            ? issues.length === 0
            : issues.length > 0,
          ...(problem ? { problem } : {}),
        } satisfies RepositoryRecoveryStatus;
      });
    }
    if ((REPOSITORY_ARCHIVE_METHODS as readonly string[]).includes(method)) {
      assertArguments(payload);
      if (method === "repositories.finishImport") {
        if (Object.keys(payload).some((key) => key !== "operationId"))
          throw new ToolRuntimeError(
            "INVALID_REPOSITORY_ARCHIVE",
            "配置恢复标识无效"
          );
        return this.repositoryArchives.finishImport(
          payload.operationId as string
        );
      }
      if (method === "repositories.importFiles")
        return this.repositoryArchives.importFiles(
          payload as unknown as import("../shared/runtime/repository-archive").RepositoryFileRestoreCommand
        );
      if (method === "repositories.import")
        return this.repositoryArchives.import(
          payload as unknown as import("../shared/runtime/repository-archive").RepositoryRestoreCommand
        );
      if (
        Object.keys(payload).some(
          (key) =>
            key !== "id" &&
            !(method === "repositories.release" && key === "lease")
        )
      )
        throw new ToolRuntimeError(
          "INVALID_REPOSITORY_SNAPSHOT",
          "备份标识无效，请重新导出配置"
        );
      const lease: unknown = payload.lease;
      validateSnapshotLease(lease);
      return method === "repositories.export"
        ? this.repositoryArchives.export(payload.id as string)
        : this.repositoryArchives.release(payload.id as string, lease);
    }
    if (
      method === "plugins.readRuntime" ||
      method === "plugins.refreshRuntime"
    ) {
      if (payload !== null)
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "插件运行查询无需参数");
      await this.ready;
      return method === "plugins.readRuntime"
        ? this.pluginRuntime.snapshot()
        : this.pluginRuntime.refresh();
    }
    if ((PLUGIN_MANAGEMENT_METHODS as readonly string[]).includes(method)) {
      if (method === "plugins.catalog" || method === "plugins.readStates") {
        if (payload !== null)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "插件查询无需参数");
        return method === "plugins.catalog"
          ? this.plugins.readCatalog()
          : this.plugins.readStates();
      }
      assertArguments(payload);
      if (method === "plugins.readSettings") {
        if (
          Object.keys(payload).some((k) => k !== "id") ||
          typeof payload.id !== "string"
        )
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择插件");
        return this.plugins.readSettings(payload.id);
      }
      if (method === "plugins.saveSettings")
        return this.plugins.saveSettings(
          payload as unknown as PluginSettingsSave
        );
      return this.plugins.saveStates(payload as unknown as PluginStatesSave);
    }
    if ((STARTUP_METHODS as readonly string[]).includes(method)) {
      await this.ready;
      if (method === "startup.read") {
        if (payload !== null)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "启动项查询无需参数");
        return this.startup.read();
      }
      assertArguments(payload);
      return this.startup.setEnabled(
        payload as unknown as StartupEnableCommand
      );
    }
    if ((VCP_EMOTICON_METHODS as readonly string[]).includes(method)) {
      assertArguments(payload);
      if (Object.keys(payload).length)
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "表情包索引操作无需参数"
        );
      await this.ready;
      return method === "vcpEmoticons.read"
        ? this.vcpEmoticons.read()
        : this.vcpEmoticons.refresh();
    }
    if ((VCP_RUNTIME_METHODS as readonly string[]).includes(method)) {
      await this.ready;
      return this.vcpRuntime.call(method, payload);
    }
    if ((COOKIE_REPOSITORY_METHODS as readonly string[]).includes(method)) {
      try {
        return await this.distilleryCookies.call(method, payload);
      } catch (error) {
        if (error instanceof ToolRuntimeError) throw error;
        throw new ToolRuntimeError(
          "DISTILLERY_COOKIES_FAILED",
          "Cookie 身份无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      [
        "distilleryRecipes.list",
        "distilleryRecipes.get",
        "distilleryRecipes.match",
        "distilleryRecipes.mutate",
      ].includes(method)
    ) {
      try {
        if (method === "distilleryRecipes.list") {
          if (payload !== null)
            throw new JsonDocumentError(
              "DISTILLERY_RECIPES_INVALID",
              "配方列表查询无需参数"
            );
          return await this.distilleryRecipes.list();
        }
        if (method === "distilleryRecipes.get") {
          assertArguments(payload);
          if (
            Object.keys(payload).some((k) => k !== "id") ||
            typeof payload.id !== "string"
          )
            throw new JsonDocumentError(
              "DISTILLERY_RECIPES_INVALID",
              "请选择有效的站点配方"
            );
          return await this.distilleryRecipes.get(payload.id);
        }
        if (method === "distilleryRecipes.match") {
          assertArguments(payload);
          if (
            Object.keys(payload).some((k) => !["url", "content"].includes(k)) ||
            typeof payload.url !== "string" ||
            (payload.content !== undefined &&
              typeof payload.content !== "string")
          )
            throw new JsonDocumentError(
              "DISTILLERY_RECIPES_INVALID",
              "请输入有效的配方匹配地址和正文"
            );
          return await this.distilleryRecipes.match(
            payload.url,
            payload.content as string | undefined
          );
        }
        return await this.distilleryRecipes.mutate(payload);
      } catch (error) {
        if (
          error instanceof JsonDocumentError ||
          error instanceof HtmlExtractionError
        )
          throw error;
        throw new ToolRuntimeError(
          "DISTILLERY_RECIPES_FAILED",
          "站点配方无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      [
        "assetSettings.read",
        "assetSettings.save",
        "assetSettings.readView",
        "assetSettings.saveView",
      ].includes(method)
    ) {
      try {
        const domain = method.endsWith("View") ? "view" : "conversion";
        if (
          method === "assetSettings.read" ||
          method === "assetSettings.readView"
        ) {
          if (payload !== null)
            throw new ToolRuntimeError(
              "ASSET_SETTINGS_INVALID",
              "资产管理设置查询无需参数"
            );
          return await this.assetSettings.read(domain);
        }
        return await this.assetSettings.save(domain, payload);
      } catch (error) {
        if (error instanceof ToolRuntimeError) throw error;
        throw new ToolRuntimeError(
          "ASSET_SETTINGS_FAILED",
          "资产管理设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      method === "assetDescriptionSettings.read" ||
      method === "assetDescriptionSettings.save"
    ) {
      try {
        if (method === "assetDescriptionSettings.read") {
          if (payload !== null)
            throw new ToolRuntimeError(
              "ASSET_DESCRIPTION_SETTINGS_INVALID",
              "描述设置查询无需参数"
            );
          return await this.assetDescriptionSettings.read();
        }
        return await this.assetDescriptionSettings.save(payload);
      } catch (error) {
        if (error instanceof ToolRuntimeError) throw error;
        throw new ToolRuntimeError(
          "ASSET_DESCRIPTION_SETTINGS_FAILED",
          "描述生成设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      method === "approvalSettings.read" ||
      method === "approvalSettings.save"
    ) {
      try {
        if (method === "approvalSettings.read") {
          if (payload !== null)
            throw new ToolRuntimeError(
              "APPROVAL_SETTINGS_INVALID",
              "审批模型设置查询无需参数"
            );
          return await this.approvalSettings.read();
        }
        const receipt = await this.approvalSettings.save(payload);
        const { config } = await this.approvalSettings.read();
        this.toolApprovalPolicy.setMaxConcurrency(config.maxConcurrency);
        return receipt;
      } catch (error) {
        if (
          error instanceof JsonDocumentError ||
          error instanceof ToolRuntimeError
        )
          throw error;
        throw new ToolRuntimeError(
          "APPROVAL_SETTINGS_FAILED",
          "审批模型设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      method === "transcriptionSettings.read" ||
      method === "transcriptionSettings.save"
    ) {
      try {
        if (method === "transcriptionSettings.read") {
          if (payload !== null)
            throw new JsonDocumentError(
              "TRANSCRIPTION_SETTINGS_INVALID",
              "转写设置查询无需参数"
            );
          return await this.transcriptionSettings.read();
        }
        return await this.transcriptionSettings.save(payload);
      } catch (error) {
        if (error instanceof JsonDocumentError) throw error;
        throw new ToolRuntimeError(
          "TRANSCRIPTION_SETTINGS_FAILED",
          "转写设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      method === "distillerySettings.read" ||
      method === "distillerySettings.save"
    ) {
      try {
        if (method === "distillerySettings.read") {
          if (payload !== null)
            throw new JsonDocumentError(
              "DISTILLERY_SETTINGS_INVALID",
              "网页偏好设置查询无需参数"
            );
          return await this.distillerySettings.read();
        }
        return await this.distillerySettings.save(payload);
      } catch (error) {
        if (error instanceof JsonDocumentError) throw error;
        throw new ToolRuntimeError(
          "DISTILLERY_SETTINGS_FAILED",
          "网页偏好设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (method === "vcpAdminPanel.open") {
      assertArguments(payload);
      if (Object.keys(payload).length)
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "打开管理面板无需参数");
      return this.vcpAdminPanel.open(
        (await this.vcpSettings.read("connection")).config
      );
    }
    if (method === "vcpSettings.read") {
      assertArguments(payload);
      if (
        Object.keys(payload).some((k) => k !== "scope") ||
        !["connection", "distributed"].includes(payload.scope as string)
      )
        throw new ToolRuntimeError(
          "VCP_SETTINGS_INVALID",
          "请选择需要加载的 VCP 配置"
        );
      return this.vcpSettings.read(
        payload.scope as "connection" | "distributed"
      );
    }
    if (method === "vcpSettings.save") return this.vcpSettings.save(payload);
    if (method === "vcpTools.submit") {
      await this.ready;
      return this.vcpTools.submit(payload);
    }
    if ((FILE_TRANSFER_METHODS as readonly string[]).includes(method)) {
      assertArguments(payload);
      await this.ready;
      if (method === "fileOperator.prepareTransfer") {
        this.fileTransfers.validate(payload);
        return this.tools.submit({
          operationId: payload.operationId,
          toolId: "aio-file-operator",
          method: FILE_TRANSFER_TASK_METHOD,
          args: { path: payload.path, source: { ...payload.source } },
        });
      }
      const input =
        payload as unknown as FileTransferRpc["fileOperator.readTransferChunk"]["params"];
      if (
        typeof input.taskId !== "string" ||
        !input.taskId ||
        input.taskId.length > 128
      )
        throw new ToolRuntimeError(
          "FILE_TRANSFER_INVALID",
          "文件外传任务标识无效"
        );
      const task = (await this.tools.read(input.taskId)).snapshot;
      if (
        task.toolId !== "aio-file-operator" ||
        task.method !== FILE_TRANSFER_TASK_METHOD
      )
        throw new ToolRuntimeError(
          "FILE_TRANSFER_INVALID",
          "此任务属于其他操作"
        );
      if (method === "fileOperator.closeTransfer") {
        await this.tools.cancel(task.id);
        await this.fileTransfers.release(task.id);
        return null;
      }
      if (["failed", "cancelled", "interrupted"].includes(task.status))
        throw new ToolRuntimeError(
          task.error?.code ?? "FILE_TRANSFER_FAILED",
          task.error?.message ?? "文件外传已停止"
        );
      if (task.status === "accepted" || task.status === "waitingApproval")
        return { status: "pending" };
      if (task.status === "running" && !this.fileTransfers.has(task.id))
        return { status: "pending" };
      return this.fileTransfers.read(task.id, input.offset);
    }
    if (
      (FILE_OPERATOR_SETTINGS_METHODS as readonly string[]).includes(method)
    ) {
      if (method === "fileOperator.readSettings")
        return this.fileSettings.read();
      if (method === "fileOperator.defaultDirectories")
        return this.fileSettings.defaultDirectories();
      const source = (
        position?: import("./file-operator/audit").FileTaskAuditPosition
      ) =>
        this.tools.projectTasks(
          (tasks, active) => projectFileTaskAudit(tasks, position, active),
          "aio-file-operator",
          position?.through
        );
      if (method === "fileOperator.readAudit")
        return this.fileSettings.readAudit(source);
      assertArguments(payload);
      if (method === "fileOperator.clearAudit")
        return this.fileSettings.clearAudit(
          payload as unknown as FileOperatorSettingsRpc["fileOperator.clearAudit"]["params"],
          source
        );
      if (method === "fileOperator.saveSettings")
        return this.fileSettings.save(
          payload as unknown as FileOperatorSettingsRpc["fileOperator.saveSettings"]["params"]
        );
      return this.fileSettings.clearSecurityAudit(
        payload as unknown as FileOperatorSettingsRpc["fileOperator.clearSecurityAudit"]["params"]
      );
    }
    if ((QUICK_ACTION_METHODS as readonly string[]).includes(method)) {
      if (method === "quickActions.read") {
        if (payload !== null)
          throw new ToolRuntimeError(
            "QUICK_ACTION_INVALID",
            "快捷操作查询无需参数"
          );
        return this.quickActions.read();
      }
      return this.quickActions.mutate(payload as QuickActionMutation);
    }
    if (
      (USER_PROFILE_REPOSITORY_METHODS as readonly string[]).includes(method)
    ) {
      if (method === "userProfiles.list") return this.userProfiles.list();
      assertArguments(payload);
      switch (method as keyof UserProfileRepositoryRpc) {
        case "userProfiles.get":
          return this.userProfiles.get(payload.id as string);
        case "userProfiles.resolve":
          return this.userProfiles.resolve(
            payload.agentUserProfileId as string | null | undefined
          );
        case "userProfiles.markUsed":
          return this.userProfiles.markUsed(
            payload as unknown as UserProfileRepositoryRpc["userProfiles.markUsed"]["params"]
          );
        case "userProfiles.save":
          return this.userProfiles.save(
            payload as unknown as UserProfileRepositoryRpc["userProfiles.save"]["params"]
          );
        case "userProfiles.delete":
          return this.userProfiles.delete(
            payload as unknown as UserProfileRepositoryRpc["userProfiles.delete"]["params"]
          );
        case "userProfiles.selectGlobal":
          return this.userProfiles.selectGlobal(
            payload as unknown as UserProfileRepositoryRpc["userProfiles.selectGlobal"]["params"]
          );
        case "userProfiles.previewFile":
          return this.userProfiles.previewFile((payload as { id: string }).id);
        case "userProfiles.refreshFile":
          return this.userProfiles.refreshFile(
            payload as unknown as UserProfileRepositoryRpc["userProfiles.refreshFile"]["params"]
          );
      }
    }
    if ((SESSION_REPOSITORY_METHODS as readonly string[]).includes(method)) {
      await this.ready;
      if (method === "sessions.exportRepository") {
        return this.repositoryArchives.exportSession();
      }
      if (method === "sessions.list") return this.sessions.list();
      if (method === "sessions.reconcile") return this.sessions.reconcile();
      if (method === "sessions.diagnostics") return this.sessions.diagnostics();
      if (method === "sessions.clearQuarantine")
        return this.sessions.clearQuarantine();
      assertArguments(payload);
      switch (method as keyof SessionRepositoryRpc) {
        case "sessions.mutateTree": {
          // A transport hint must never participate in durable operation identity.
          const { baseHash, ...command } =
            payload as unknown as SessionRepositoryRpc["sessions.mutateTree"]["params"];
          const result = await this.afterSessionCommit(
            this.sessions.mutateTree(command),
            command.id
          );
          const update = this.sessionChanges.encode(result.snapshot, baseHash);
          return update && "baseHash" in update
            ? { receipt: result.receipt, snapshot: null, changes: update }
            : result;
        }
        case "sessions.importRepository":
          return this.repositoryArchives.import({
            operationId: payload.operationId as string,
            sessions: payload.relative as string,
            merge: payload.merge as boolean,
          });
        case "sessions.importSession":
          return this.afterSessionCommit(
            this.sessions.importSession(
              payload as unknown as SessionRepositoryRpc["sessions.importSession"]["params"]
            ),
            (payload.session as { id?: string })?.id
          );
        case "sessions.readSnapshotHistory":
          return this.sessions.readSnapshotHistory(payload.id as string);
        case "sessions.readSnapshotAttempt":
          return this.sessions.snapshots.readAttempt(
            payload.id as string,
            payload.attemptId as string
          );
        case "sessions.readSnapshots":
          return this.sessions.readSnapshots(payload.id as string);
        case "sessions.prepareSnapshotCapture":
          return this.sessions.snapshots.prepare(payload.id as string);
        case "sessions.reserveSnapshotAttempt":
          return this.sessions.snapshots.reserve(
            payload.id as string,
            payload.requestId as string,
            payload.epoch as string
          );
        case "sessions.saveSnapshotAttempt":
          await this.sessions.snapshots.save(
            (
              payload as unknown as SessionRepositoryRpc["sessions.saveSnapshotAttempt"]["params"]
            ).attempt,
            payload.epoch as string
          );
          return null;
        case "sessions.clearSnapshots":
          if (typeof payload.operationId !== "string")
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "请提供清空操作标识"
            );
          await this.sessions.snapshots.clear(
            payload.id as string,
            payload.operationId as string
          );
          return null;
        case "sessions.get":
          return this.sessionChanges.encode(
            await this.sessions.get(payload.id as string),
            typeof payload.baseHash === "string" ? payload.baseHash : undefined
          );
        case "sessions.observeHead":
          return this.sessions.observeHead(payload.id as string);
        case "sessions.workspaceFile":
          return resolveWorkspaceFile(
            this.root,
            payload.id,
            payload.file,
            (await this.fileSettings.read()).config
          );
        case "sessions.workspace": {
          const { id, create } = payload;
          if (
            (id !== undefined &&
              (typeof id !== "string" || !id || id.length > 1024)) ||
            (create !== undefined && typeof create !== "boolean")
          )
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "请选择有效的工作区"
            );
          if (create && id && !(await this.sessions.get(id)))
            throw new ToolRuntimeError(
              "SESSION_NOT_FOUND",
              "会话已删除，请重新选择会话"
            );
          return create
            ? openWorkspaceDirectory(this.root, id)
            : getToolWorkDirectory(this.root, id);
        }
        case "sessions.materialize":
          return this.sessions.materialize(payload.id as string);
        case "sessions.save":
          return this.afterSessionCommit(
            this.sessions.save(
              payload as unknown as SessionRepositoryRpc["sessions.save"]["params"]
            ),
            (payload.session as { id?: string })?.id
          );
        case "sessions.updateIndex":
          return this.afterSessionCommit(
            this.sessions.updateIndex(
              payload as unknown as SessionRepositoryRpc["sessions.updateIndex"]["params"]
            ),
            payload.id as string
          );
        case "sessions.delete":
          return this.afterSessionCommit(
            this.sessions.delete(
              payload as unknown as SessionRepositoryRpc["sessions.delete"]["params"]
            ),
            payload.id as string
          );
        case "sessions.saveFolders":
          return this.sessions.saveFolders(
            payload as unknown as SessionRepositoryRpc["sessions.saveFolders"]["params"]
          );
        case "sessions.refreshFile":
          return this.afterSessionCommit(
            this.sessions.refreshFile(
              payload as unknown as SessionRepositoryRpc["sessions.refreshFile"]["params"]
            ),
            payload.id as string
          );
      }
    }
    if ((AGENT_REPOSITORY_METHODS as readonly string[]).includes(method)) {
      if (method === "agents.list") return this.agents.list(true);
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        throw new AgentRepositoryError(
          "INVALID_AGENT_COMMAND",
          "智能体操作参数无效"
        );
      switch (method as keyof AgentRepositoryRpc) {
        case "agents.markUsed":
          return this.agents.markUsed((payload as { id: string }).id);
        case "agents.get":
          return this.agents.get((payload as { id: string }).id);
        case "agents.patch":
          return this.agents.patch(
            payload as AgentRepositoryRpc["agents.patch"]["params"]
          );
        case "agents.save":
          return this.agents.save(
            payload as AgentRepositoryRpc["agents.save"]["params"]
          );
        case "agents.delete":
          return this.agents.delete(
            payload as AgentRepositoryRpc["agents.delete"]["params"]
          );
        case "agents.previewFile":
          return this.agents.previewFile((payload as { id: string }).id);
        case "agents.refreshFile":
          return this.agents.refreshFile(
            payload as AgentRepositoryRpc["agents.refreshFile"]["params"]
          );
      }
    }
    if (!(TOOL_RUNTIME_METHODS as readonly string[]).includes(method))
      throw new ToolRuntimeError(
        "METHOD_NOT_IMPLEMENTED",
        "后台工具方法未实现"
      );
    await this.ready;
    switch (method as keyof ToolRuntimeRpc) {
      case "tools.claimVisualPreview":
        return this.visualPreviews.claim();
      case "tools.finishVisualPreview":
        return this.visualPreviews.finish(payload);
      case "tools.query": {
        assertArguments(payload);
        if (
          typeof payload.toolId !== "string" ||
          typeof payload.method !== "string"
        )
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择工具方法");
        assertArguments(payload.args);
        return this.tools.query(payload.toolId, payload.method, payload.args);
      }
      case "tools.describeAgent":
        return this.discovery.describe(
          payload as ToolRuntimeRpc["tools.describeAgent"]["params"]
        );
      case "tools.list":
        return this.registry.describe();
      case "tools.listTasks":
        return this.tools.list();
      case "tools.taskHistory":
        assertArguments(payload);
        return this.tools.history(payload);
      case "tools.resolveFileRecovery": {
        assertArguments(payload);
        if (
          Object.keys(payload).some(
            (key) => !["taskId", "expectedVersion"].includes(key)
          )
        )
          throw new ToolRuntimeError(
            "INVALID_COMMAND",
            "请刷新任务详情后确认文件恢复"
          );
        const task = await this.tools.resolveFileRecovery(
          payload.taskId as string,
          payload.expectedVersion as string
        );
        // Save the review first. A retry may finish journal cleanup after a crash or disk error.
        try {
          await this.fileReplacements?.acknowledgeTask(task.id);
        } catch (cause) {
          createModuleLogger("backend/file-recovery").error(
            "已保存的文件恢复确认等待下次启动清理日志",
            cause
          );
        }
        return task;
      }
      case "tools.clearTaskResult":
        assertArguments(payload);
        if (Object.keys(payload).some((key) => key !== "taskId"))
          throw new ToolRuntimeError("INVALID_COMMAND", "请选择工具任务");
        return this.tools.clearTaskResult(payload.taskId as string);
      case "tools.findTask":
        assertArguments(payload);
        if (Object.keys(payload).some((key) => key !== "operationId"))
          throw new ToolRuntimeError("INVALID_COMMAND", "工具操作标识无效");
        return this.tools.findTask(payload.operationId as string);
      case "tools.listApprovals":
        return this.tools.listApprovals();
      case "tools.resolveApproval":
        assertArguments(payload);
        return this.tools.resolveApproval(
          payload as unknown as ToolRuntimeRpc["tools.resolveApproval"]["params"]
        );
      case "tools.getProcessPermissions":
        assertArguments(payload);
        return this.tools.getProcessPermissions(payload.agentId as string);
      case "tools.saveProcessPermissions":
        assertArguments(payload);
        return this.tools.saveProcessPermissions(
          payload as unknown as ToolRuntimeRpc["tools.saveProcessPermissions"]["params"]
        );
      case "tools.getToolSettings":
        assertArguments(payload);
        if (
          Object.keys(payload).some((k) => k !== "toolId") ||
          typeof payload.toolId !== "string"
        )
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择工具");
        return this.tools.getToolSettings(payload.toolId);
      case "tools.saveToolSettings":
        assertArguments(payload);
        return this.tools.saveToolSettings(
          payload as unknown as ToolRuntimeRpc["tools.saveToolSettings"]["params"]
        );
      case "tools.getSettings":
        return this.tools.getSettings();
      case "tools.saveSettings":
        assertArguments(payload);
        return this.tools.saveSettings(
          payload as unknown as ToolRuntimeRpc["tools.saveSettings"]["params"]
        );
      case "tools.getContext":
        assertArguments(payload);
        if (typeof payload.toolId !== "string")
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择上下文服务");
        assertArguments(payload.settings);
        return this.tools.getContext(payload.toolId, payload.settings);
      case "tools.submitUser":
        assertArguments(payload);
        return this.tools.submitUser(
          payload as unknown as ToolRuntimeRpc["tools.submitUser"]["params"]
        );
      case "tools.submitAgent":
        assertArguments(payload);
        return this.tools.submitAgent(
          payload as unknown as ToolRuntimeRpc["tools.submitAgent"]["params"]
        );
      case "tools.submit":
        assertArguments(payload);
        return this.tools.submit(
          payload as unknown as ToolRuntimeRpc["tools.submit"]["params"]
        );
      case "tools.getTask":
      case "tools.cancel":
      case "tools.cancelAndDrain": {
        assertArguments(payload);
        if (typeof payload.taskId !== "string" || !payload.taskId)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请选择工具任务");
        if (method === "tools.cancel") return this.tools.cancel(payload.taskId);
        if (method === "tools.cancelAndDrain") {
          await this.tools.cancelAndDrain(payload.taskId);
          return (await this.tools.read(payload.taskId)).snapshot;
        }
        return this.tools.read(
          payload.taskId,
          payload.cursor as unknown as ToolTaskCursor | undefined
        );
      }
    }
  }
  async shutdown(reason?: "restart") {
    this.contextLifetime.abort();
    this.repositoryAccess.stop();
    const failures: unknown[] = [];
    // Preserve dependency order and drain every owner, even if an earlier close fails.
    for (const close of [
      () => this.ready.catch(() => {}),
      () => this.agents.stopWatching(),
      () => this.macroOwner.dispose(),
      () =>
        Promise.allSettled([...this.contextScopes].map((dispose) => dispose())),
      () => this.repositoryArchives.shutdown(),
      () => this.pluginRuntime.shutdown(),
      () => this.startup.shutdown(),
      () => this.vcpRuntime.shutdown(),
      () => this.vcpAdminPanel.shutdown(),
      () => this.vcpEmoticons.shutdown(),
      () => this.chatSessions.shutdown(reason),
      () => this.tools.shutdown(),
      () => this.distilleryExecution.shutdown(),
      () => this.distilleryCloud.shutdown(),
      () => this.distillery?.shutdown(),
      () => this.registry.shutdown(),
      () => this.repositoryAccess.drain(),
      () => this.repositoryFiles.close(),
      () => this.repositoryInputs.close(),
      () => this.fileReplacements?.close(),
      () => this.sessions.close(),
      () => this.quickActions.close(),
      () => this.imageLibraries.close(),
      () => this.userProfiles.close(),
      () => this.fileSettings.close(),
      () => this.vcpSettings.shutdown(),
      () => this.assetDescriptionSettings.shutdown(),
      () => this.assetSettings.shutdown(),
      () => this.approvalSettings.shutdown(),
      () => this.transcriptionSettings.shutdown(),
      () => this.distillerySettings.shutdown(),
      () => this.distilleryRecipes.shutdown(),
      () => this.distilleryCookies.shutdown(),
      () => this.plugins.shutdown(),
    ]) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
  }
}
