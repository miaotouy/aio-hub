// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { version } from "../../package.json";
import { assetPath } from "./host/asset-path";
import { JsonDocumentError } from "../backend/storage/json-document";
import { ToolHistoryRepository } from "../backend/history/repository";
import {
  TOOL_HISTORY_METHOD,
  type HistoryModule,
} from "../shared/runtime/tool-history";
import { TranscriptionRuntime } from "../backend/transcription/runtime";
import {
  TRANSCRIPTION_METHODS,
  type TranscriptionRpc,
} from "../shared/transcription/runtime";
import { createPluginOcrClient } from "../shared/runtime/plugin-ocr-client";
import { createBackendToolsClient } from "../shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../shared/runtime/tools";
import { NativeDatabaseArchive } from "./host/native-database-archive";
import { isRecallArchivePath } from "../shared/runtime/recall-archive";
import { NativeKnowledgeArchive } from "./host/knowledge-archive";
import { RepositoryOwnerError } from "../shared/runtime/repository-owner";
import { REPOSITORY_ARCHIVE_METHODS } from "../shared/runtime/repository-archive";
import { RecallBackup } from "./recall/backup";
import {
  RECALL_BACKUP_HOST_METHOD,
  recallBackupRequest,
} from "./recall/private-protocol";
import { AssetRuntime } from "./assets/runtime";
import { MEDIA_AGENT_TOOL_ID } from "../shared/runtime/media-generation";
import { galleryTaskOutputs } from "./assets/gallery-history";
import {
  ASSET_HOST_METHODS,
  type AssetHostMethod,
} from "./assets/private-protocol";
import { createMediaAssetImporter } from "./media-generation";
import { readMediaConcurrency } from "./host/media-settings";
import { llmHttpFetch } from "./host/network/node-fetch";
import { ChatPipelineSettingsRepository } from "../backend/chat/pipeline-settings";
import { ChatSettingsRepository } from "../backend/chat/settings-repository";
import {
  WorldbooksRepository,
  WorldbooksError,
} from "../backend/worldbooks/repository";
import { WORLDBOOK_METHODS } from "../shared/runtime/worldbooks";
import { RecallWorkspaceRepository } from "../backend/recall/workspace";
import { RECALL_WORKSPACE_METHODS } from "../shared/runtime/recall-workspace";
import { CHAT_SETTINGS_METHODS } from "../shared/runtime/chat-settings";
import { CHAT_PIPELINE_SETTINGS_METHODS } from "../shared/runtime/chat-pipeline-settings";
import { ChatAttachmentTextRuntime } from "../backend/chat/attachment-text-runtime";
import { CHAT_ATTACHMENT_TEXT_METHODS } from "../shared/runtime/chat-attachment-text";
import { SubAgentRuntime } from "../backend/sub-agents/runtime";
import {
  SUB_AGENT_METHODS,
  type SubAgentRpc,
} from "../shared/runtime/sub-agents";
import {
  EXTERNAL_AGENT_METHODS,
  type ExternalAgentRpc,
} from "../shared/runtime/external-agents";
import {
  ChatInputCompletionRuntime,
  ChatInputCompletionError,
} from "../backend/chat/input-completion-runtime";
import {
  CHAT_INPUT_METHODS,
  type ChatInputRpc,
} from "../shared/runtime/chat-input";
import {
  ChatSearchRuntime,
  ChatSearchError,
} from "../backend/chat/search-runtime";
import {
  CHAT_SEARCH_METHODS,
  type ChatSearchRpc,
  type ChatSearchEvent,
} from "../shared/runtime/chat-search";
import { ChatGenerationRuntime } from "../backend/chat/generation-runtime";
import {
  CHAT_GENERATION_METHODS,
  type ChatGenerationRpc,
} from "../shared/runtime/chat-generation";
import { ChatTranscriptionPreparation } from "../backend/chat/transcription-preparation";
import { ChatTranscriptionTasks } from "../backend/chat/transcription-tasks";
import { createModuleLogger } from "../backend/logging";
import { ChatTranscriptionRuntime } from "../backend/chat/transcription-runtime";
import { ChatSingleNodeRuntime } from "../backend/chat/single-node-runtime";
import { ChatCompressionRuntime } from "../backend/chat/compression-runtime";
import { CHAT_COMPRESSION_METHODS } from "../shared/runtime/chat-compression";
import { CHAT_TOPIC_METHOD } from "../shared/runtime/chat-topic";
import { ChatMaintenanceRuntime } from "../backend/chat/maintenance-runtime";
import { ChatResponseRuntime } from "../backend/chat/response-runtime";
import { ChatPipelineRuntime } from "../backend/chat/pipeline-runtime";
import { ChatTokenRuntime } from "../backend/chat/token-runtime";
import { CHAT_TOKEN_METHODS } from "../shared/runtime/chat-tokens";
import { ChatContextRuntime } from "../backend/chat/context-runtime";
import { ChatContextError } from "../backend/chat/context-command";
import { KnowledgeAccessError } from "../shared/knowledge/access";
import { ContextDependencyError } from "../shared/chat/context-errors";
import { CHAT_CONTEXT_METHODS } from "../shared/runtime/chat-context";
import { UserProfileRepositoryError } from "../backend/user-profiles/repository";
import { SessionRepositoryError } from "../backend/chat/document";
import { AgentRepositoryError } from "../backend/agents/repository";
import { BackendServices } from "../backend/services";
import { ToolRuntimeError } from "../backend/tools/types";
import { BackgroundHttpRequests } from "./http-requests";
import { ChannelTaskRecords } from "./channel-task-records";
import { NodeTaskRecordStorage } from "./host/task-record-storage";
import { ChannelProbeDrafts } from "./probe-drafts";
import { NodeModelPreferences } from "./host/model-preferences";
import { ChannelTaskError, ChannelTaskRuntime } from "./channel-tasks";
import { CallLogService } from "../backend/llm-call-log/service";
import { callLogMethods } from "../shared/runtime/call-logs";
import { createVideoReader } from "../backend/chat/responses-video-reader";
import { ChannelModelServices } from "../llm-apis/execution/modelServices";
import type {
  BackgroundModelHostCapabilities,
  BackgroundContextHostCapabilities,
} from "./host/capabilities";
import { BackgroundContextServices } from "./context/services";
import { createKeyExecutionPort } from "../llm-apis/configuration/keyExecutionPort";
import { LlmKeyState } from "../llm-apis/configuration/keyStateRuntime";
import type { KeyStateSnapshot } from "../llm-apis/configuration/keyProtocol";
import { LlmConfiguration } from "../llm-apis/configuration/configurationRuntime";
import {
  NodeConfigurationStorage,
  NodeKeyStateStorage,
} from "./host/configuration-storage";
import { dispatchBackgroundRuntimeRequest } from "./dispatch";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundJsRuntimeRequest,
  type BackgroundJsRuntimeResponse,
} from "./protocol";
import { PhpFormatter } from "./php-formatter";
import { InternalInspectorService } from "../backend/llm-inspector/service";
import { INTERNAL_INSPECTOR_METHODS } from "../shared/runtime/llm-inspector";

/** One business owner per Worker. Host capabilities are assembled before ready. */
export class BackgroundRuntimeServices {
  readonly internalInspector = new InternalInspectorService();
  private readonly phpFormatter?: PhpFormatter;
  private http?: BackgroundHttpRequests;
  readonly assets?: AssetRuntime;
  readonly recallBackups?: RecallBackup;
  readonly backend?: BackendServices;
  readonly contexts?: BackgroundContextServices;
  readonly chatContexts?: ChatContextRuntime;
  readonly chatPipelineSettings?: ChatPipelineSettingsRepository;
  readonly chatSettings?: ChatSettingsRepository;
  readonly recallWorkspace?: RecallWorkspaceRepository;
  readonly worldbooks?: WorldbooksRepository;
  readonly chatTokens?: ChatTokenRuntime;
  readonly chatAttachmentText?: ChatAttachmentTextRuntime;
  readonly chatInput?: ChatInputCompletionRuntime;
  readonly chatSearch?: ChatSearchRuntime;
  readonly chatPipelines?: ChatPipelineRuntime;
  readonly chatResponses?: ChatResponseRuntime;
  readonly chatMaintenance?: ChatMaintenanceRuntime;
  readonly chatCompressions?: ChatCompressionRuntime;
  readonly chatSingleNodes?: ChatSingleNodeRuntime;
  readonly chatGenerations?: ChatGenerationRuntime;
  readonly subAgents?: SubAgentRuntime;
  readonly chatTranscriptions?: ChatTranscriptionRuntime;
  readonly chatTranscriptionTasks?: ChatTranscriptionTasks;
  readonly transcriptions?: TranscriptionRuntime;
  readonly chatTranscriptionPreparation?: ChatTranscriptionPreparation;
  readonly configuration?: LlmConfiguration;
  readonly keys?: LlmKeyState;
  readonly models?: ChannelModelServices;
  readonly callLogs?: CallLogService;
  readonly tasks?: ChannelTaskRuntime;
  private probeDrafts = new ChannelProbeDrafts();
  private histories?: Record<HistoryModule, ToolHistoryRepository>;
  private pending = new Set<Promise<BackgroundJsRuntimeResponse>>();
  private stopping?: Promise<void>;
  constructor(
    root?: string,
    publishKeyState?: (snapshot: KeyStateSnapshot) => void,
    network?: BackgroundModelHostCapabilities,
    context?: BackgroundContextHostCapabilities,
    publishUserProfilesChanged?: () => void,
    publishPipelineSettingsChanged?: () => void,
    publishSkillSettingsChanged?: () => void,
    publishVcpSettingsChanged?: () => void,
    publishVcpRuntimeChanged?: () => void,
    publishVcpEmoticonsChanged?: () => void,
    publishToolSettingsChanged?: () => void,
    publishStartupChanged?: () => void,
    publishPluginsChanged?: () => void,
    publishChatSettingsChanged?: () => void,
    publishWorldbooksChanged?: () => void,
    publishRecallWorkspaceChanged?: () => void,
    publishCanvasFilesChanged?: () => void,
    publishCanvasRuntimeChanged?: () => void,
    publishDistillerySettingsChanged?: () => void,
    publishDistilleryRecipesChanged?: () => void,
    publishDistilleryCookiesChanged?: () => void,
    publishQuickActionsChanged?: () => void,
    publishTranscriptionSettingsChanged?: () => void,
    publishAssetSettingsChanged?: () => void,
    publishAgentsChanged?: () => void,
    publishChatSearchEvent?: (event: ChatSearchEvent) => void,
    publishSessionsImported?: () => void
  ) {
    if (root) {
      if (context?.ownedAssets) {
        this.assets = new AssetRuntime(root, {
          ...context.ownedAssets,
          galleryOutputs: (module) =>
            this.backend!.tools.projectTasks(
              galleryTaskOutputs,
              module === "comfyui" ? module : MEDIA_AGENT_TOOL_ID
            ),
        });
        const history = (module: HistoryModule) =>
          new ToolHistoryRepository(
            root,
            module,
            (assetId, sourceModule) =>
              this.assets!.run("remove_asset_source", {
                assetId,
                sourceModule,
              }),
            (assetId, sourceModule) =>
              this.assets!.run("add_asset_source", {
                assetId,
                origin: { type: "local", source: "", sourceModule },
              })
          );
        this.histories = {
          "smart-ocr": history("smart-ocr"),
          "color-picker": history("color-picker"),
        };
        context = { ...context, ...this.assets.contextCapabilities() };
        if (context.recallBackup) {
          const { port, appVersion, emit } = context.recallBackup;
          this.recallBackups = new RecallBackup(
            port,
            this.assets.manager,
            appVersion,
            (_event, payload) => emit(payload)
          );
        }
      }
      this.recallWorkspace = new RecallWorkspaceRepository(
        root,
        publishRecallWorkspaceChanged
      );
      this.worldbooks = new WorldbooksRepository(
        root,
        publishWorldbooksChanged
      );
      this.chatSettings = new ChatSettingsRepository(
        root,
        publishChatSettingsChanged
      );
      this.chatPipelineSettings = new ChatPipelineSettingsRepository(
        root,
        publishPipelineSettingsChanged,
        () =>
          this.backend?.pluginRuntime
            .contextProcessors()
            .map(({ execute: _execute, ...descriptor }) => descriptor) ?? []
      );
      if (context) {
        this.contexts = new BackgroundContextServices(
          root,
          context,
          (location) => {
            if (!this.backend) throw Error("VCP 附件服务尚未就绪");
            return this.backend.vcpRuntime.resolveToolMediaPath(location);
          }
        );
        if (context.runtimeRoot)
          this.phpFormatter = new PhpFormatter(context.runtimeRoot);
      }
      const resolveAssetPath = async (
        relative: string,
        signal: AbortSignal
      ) => {
        signal.throwIfAborted();
        return assetPath(await context!.getAssetRoot(signal), relative);
      };
      const preferences = new NodeModelPreferences(root);
      const fetchResource = network?.resolveProxy
        ? async (url: string, init: RequestInit) =>
            llmHttpFetch(
              url,
              init,
              {
                bodyKind: "raw",
                expandJson: false,
                relaxIdCerts: false,
                proxy: await preferences.loadProxy(init.signal ?? undefined),
              },
              network.resolveProxy!
            )
        : undefined;
      this.backend = new BackendServices({
        fetchResource,
        chatSpeed: () => this.callLogs,
        root,
        appVersion: context?.appVersion,
        appMode: context?.appMode,
        loadPolicy: context
          ? context.getLocalSecurity.bind(context)
          : undefined,
        publishUserProfilesChanged,
        listKnowledgeLibraries: context?.listKnowledgeLibraries,
        knowledge: context?.knowledge
          ? { invoke: context.knowledge, models: () => this.models }
          : undefined,
        recall: context?.recall
          ? { invoke: context.recall, models: () => this.models }
          : undefined,
        models: () => this.models,
        subAgents: context && network ? () => this.subAgents! : undefined,
        recycleFile: context?.recycleFile,
        extractPdfText: this.contexts
          ? (bytes, signal) => this.contexts!.extractPdfText(bytes, signal)
          : undefined,
        defaultFileDirectories: context?.getDefaultFileDirectories,
        skills: context?.getBuiltinSkillRoot
          ? {
              builtinRoot: context.getBuiltinSkillRoot.bind(context),
              settingsChanged: publishSkillSettingsChanged,
              fetch: fetchResource,
            }
          : undefined,
        assets: context?.manageAssets,
        importVcpToolAsset: this.assets?.importVcpToolAsset.bind(this.assets),
        assetMedia: context?.getAssetById
          ? {
              getAsset: context.getAssetById.bind(context),
              resolveAssetPath,
              chatSettings: async (signal) =>
                (await this.chatSettings!.read(signal)).settings,
            }
          : undefined,
        mediaAgent:
          network && this.assets
            ? {
                profiles: async (signal) => {
                  signal.throwIfAborted();
                  return (await this.configuration!.load()).profiles;
                },
                generate: async (options, type, task, beforeModelRequest) => {
                  task.reportProgress("正在准备生成", 0);
                  try {
                    return await this.tasks!.runMedia(
                      options,
                      { taskId: task.taskId, type },
                      {
                        headers: {
                          appName: "AIO Hub",
                          appVersion: version,
                          userAgent: `AIOHub/${version}`,
                          secChUa: '"AIO Hub"',
                          secChUaPlatform: os.platform(),
                          acceptLanguage:
                            Intl.DateTimeFormat().resolvedOptions().locale,
                        },
                      },
                      task.signal,
                      (progress) =>
                        task.reportProgress(
                          progress.statusText || "正在生成媒体",
                          progress.progress === undefined
                            ? undefined
                            : Math.min(1, Math.max(0, progress.progress / 100))
                        ),
                      beforeModelRequest
                    );
                  } catch (error) {
                    if (error instanceof ChannelTaskError)
                      throw new ToolRuntimeError(error.code, error.message);
                    throw error;
                  }
                },
                readReferenceImage: async (id, signal) => {
                  const asset = await context!.getAssetById?.(id, signal);
                  signal.throwIfAborted();
                  if (
                    asset?.type !== "image" ||
                    !asset.mimeType.startsWith("image/")
                  )
                    return null;
                  try {
                    const base64 = await this.assets!.run("get_asset_base64", {
                      relativePath: asset.path,
                    });
                    signal.throwIfAborted();
                    if (typeof base64 !== "string" || !base64) return null;
                    return {
                      type: "image",
                      id: asset.id,
                      name: asset.name,
                      mimeType: asset.mimeType,
                      size: asset.size,
                      b64: `data:${asset.mimeType};base64,${base64}`,
                    };
                  } catch {
                    signal.throwIfAborted();
                    return null;
                  }
                },
                resolveAssetPath,
              }
            : undefined,
        publishVcpSettingsChanged,
        publishVcpRuntimeChanged,
        publishVcpEmoticonsChanged,
        publishToolSettingsChanged,
        publishStartupChanged,
        publishPluginsChanged: () => {
          publishPluginsChanged?.();
          publishPipelineSettingsChanged?.();
        },
        pluginDevelopmentRoot: context?.pluginDevelopmentRoot,
        publishCanvasChanged: publishCanvasFilesChanged,
        publishVisualPreviewChanged: context?.publishVisualPreviewChanged,
        canvasTemplateRoot: context?.canvasTemplateRoot,
        publishCanvasRuntimeChanged,
        nativeRuntimeRoot: context?.runtimeRoot,
        browserCapture: context?.browserCapture,
        publishDistillerySettingsChanged,
        publishDistilleryRecipesChanged,
        publishDistilleryCookiesChanged,
        publishQuickActionsChanged,
        publishTranscriptionSettingsChanged:
          publishTranscriptionSettingsChanged,
        publishAssetSettingsChanged,
        readExportWorldbooks: (ids, signal) =>
          this.worldbooks!.readMany(ids, signal, 64 * 1024 * 1024),
        agentAssetPorts: context?.ownedAssets,
        importWorldbooks: this.worldbooks,
        agentPresetRoot: context?.agentPresetRoot,
        publishAgentsChanged,
        publishSessionsImported,
        readExportProfiles: async () =>
          (await this.configuration!.load()).profiles.map((profile) => ({
            id: profile.id,
            name: profile.name,
            models: profile.models.map((model) => ({
              id: model.id,
              name: model.name,
            })),
          })),
        branchExportPorts: {
          preview: (command, signal) => {
            if (!this.chatContexts)
              throw new Error("上下文服务尚未就绪，请稍后重试");
            return this.chatContexts.preview(command, signal);
          },
          readAttachments: (command, signal) => {
            if (!this.chatAttachmentText)
              throw new Error("附件服务尚未就绪，请稍后重试");
            return this.chatAttachmentText.read(command, signal);
          },
        },
      });
      this.chatSearch = new ChatSearchRuntime(
        this.backend,
        publishChatSearchEvent
      );
      this.backend.repositoryArchives.registerDomains(
        this.worldbooks.repositoryDomain()
      );
      this.backend.repositoryArchives.registerRestoreScope((action) =>
        this.withRestoredOwners(action)
      );
      this.backend.repositoryArchives.registerFileScope(
        (action, mode) =>
          this.configuration!.archiveScope(() =>
            this.keys!.archiveScope(
              () =>
                this.tasks
                  ? this.tasks.archiveScope(action, mode === "restore")
                  : action(),
              mode === "restore"
            )
          ),
        async (paths) => {
          await this.configuration!.validateArchive(paths);
          await this.tasks?.validateArchive(paths);
        }
      );
      if (context?.knowledgeArchive) {
        const native = new NativeKnowledgeArchive(
          context.knowledgeArchive,
          this.backend.initialize()
        );
        this.backend.repositoryArchives.registerFileScope(
          (action, mode) => native.scope(action, mode),
          (paths) => native.validate(paths)
        );
      }
      if (context?.recallArchive) {
        const native = new NativeDatabaseArchive(
          context.recallArchive,
          this.backend.initialize(),
          "recall",
          isRecallArchivePath,
          () => this.recallBackups?.hasPendingOperations ?? false
        );
        this.backend.repositoryArchives.registerFileScope(
          (action, mode) => native.scope(action, mode),
          (paths) => native.validate(paths)
        );
      }
      if (this.assets) {
        // History writes acquire their own queue before accessing assets.
        for (const history of Object.values(this.histories!))
          this.backend.repositoryArchives.registerFileScope(
            (action, mode) => history.archiveScope(action, mode === "restore"),
            (paths) => history.validateArchive(paths)
          );
        const manager = this.assets.manager;
        this.backend.repositoryArchives.registerFileScope(
          (action) => manager.archiveScope(action),
          (paths) => manager.validateArchive(paths)
        );
      }
      if (context) {
        this.chatResponses = new ChatResponseRuntime(context);
        const pluginOcr = createPluginOcrClient(
          createBackendToolsClient({
            call: async <M extends keyof ToolRuntimeRpc>(
              method: M,
              payload: ToolRuntimeRpc[M]["params"]
            ) =>
              (await this.backend!.call(
                method,
                payload
              )) as ToolRuntimeRpc[M]["result"],
          })
        );
        this.chatTranscriptions = new ChatTranscriptionRuntime(
          root,
          context,
          () => this.models,
          undefined,
          this.contexts,
          network?.resolveProxy,
          pluginOcr.recognize,
          pluginOcr.list
        );
      }
      this.keys = new LlmKeyState(
        new NodeKeyStateStorage(root),
        publishKeyState
      );
      this.configuration = new LlmConfiguration(
        new NodeConfigurationStorage(root)
      );
      if (this.contexts && this.chatResponses) {
        this.chatAttachmentText = new ChatAttachmentTextRuntime(
          root,
          this.contexts,
          this.configuration
        );
        this.chatTokens = new ChatTokenRuntime(
          root,
          this.backend,
          this.contexts,
          this.configuration,
          context?.listKnowledgeLibraries
        );
        this.chatPipelines = new ChatPipelineRuntime(
          root,
          this.backend,
          this.contexts,
          this.configuration,
          context?.recall,
          () => this.models
        );
        this.chatMaintenance = new ChatMaintenanceRuntime(
          root,
          () => this.models,
          publishSessionsImported
        );
        this.chatCompressions = new ChatCompressionRuntime(
          this.backend,
          this.chatPipelines,
          this.chatMaintenance
        );
        this.chatContexts = new ChatContextRuntime(
          this.backend,
          this.chatPipelines
        );
      }
      if (network) {
        if (network.resolveProxy)
          this.http = new BackgroundHttpRequests(network.resolveProxy);
        this.callLogs = new CallLogService(root);
        this.models = new ChannelModelServices({
          openVideo: createVideoReader(root, context),
          inspector: this.internalInspector,
          callLogs: this.callLogs,
          loadConfiguration: () => this.configuration!.load(),
          loadPreferences: (signal) => preferences.load(signal),
          keys: createKeyExecutionPort((command) => this.keys!.run(command)),
          createTransport: network.createTransport,
          diagnostics: network.diagnostics ?? {
            logger: { debug() {}, info() {}, warn() {} },
            errors: { error() {}, warn() {} },
          },
        });
        this.chatInput = new ChatInputCompletionRuntime(
          this.backend,
          this.models
        );
        this.tasks = new ChannelTaskRuntime({
          importGeneratedMedia: this.assets
            ? createMediaAssetImporter(
                this.assets.manager,
                network.resolveProxy ?? (async () => "")
              )
            : undefined,
          records: new ChannelTaskRecords(new NodeTaskRecordStorage(root)),
          loadMediaConcurrency: () => readMediaConcurrency(root),
          createScope: (options) => this.models!.createScope(options),
          createProbeScope: (id, options) =>
            this.models!.createProbeScope(options, this.probeDrafts.take(id)),
        });
      }
      if (this.chatTranscriptions && context) {
        this.chatTranscriptionTasks = new ChatTranscriptionTasks(
          root,
          this.chatTranscriptions,
          context
        );
        this.transcriptions = new TranscriptionRuntime(
          this.chatTranscriptionTasks,
          context,
          this.assets?.transcriptionResults()
        );
        this.assets?.connectRemovalScope((assetId, prepare) =>
          this.chatTranscriptionTasks!.withAssetRemoval(assetId, prepare)
        );
        this.backend.repositoryArchives.registerDomains(
          this.chatTranscriptionTasks.repositoryDomain()
        );
        this.chatTranscriptionPreparation = new ChatTranscriptionPreparation(
          this.chatTranscriptionTasks,
          context
        );
        if (this.chatResponses && this.chatMaintenance) {
          this.chatSingleNodes = new ChatSingleNodeRuntime(
            this.backend,
            this.chatResponses,
            this.chatMaintenance,
            () => this.models,
            this.chatTranscriptionPreparation,
            network?.resolveProxy
          );
          this.chatGenerations = new ChatGenerationRuntime(
            this.backend,
            this.chatPipelines!,
            this.chatSingleNodes
          );
          if (network) {
            this.subAgents = new SubAgentRuntime(
              this.backend,
              this.chatGenerations,
              this.configuration,
              root
            );
            void this.subAgents
              .ready()
              .catch((error) =>
                createModuleLogger("backend/sub-agents").error(
                  "子任务恢复失败",
                  error
                )
              );
          }
        }
        void this.chatTranscriptionTasks
          .ready()
          .catch((error) =>
            createModuleLogger("backend/chat/transcription-tasks").error(
              "转写任务恢复失败",
              error
            )
          );
      }
    }
  }
  private failure(
    request: BackgroundJsRuntimeRequest,
    code: string,
    message: string
  ): BackgroundJsRuntimeResponse {
    return {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: request.id,
      ok: false,
      error: {
        code,
        message,
        retryable: [
          "REPOSITORY_RESTORING",
          "REPOSITORY_REQUESTS_ACTIVE",
          "REPOSITORY_SNAPSHOT_BUSY",
          "REPOSITORY_CHANNELS_ACTIVE",
          "REPOSITORY_MODELS_ACTIVE",
          "REPOSITORY_CONTEXT_ACTIVE",
          "REPOSITORY_NETWORK_ACTIVE",
          "REPOSITORY_STARTUP_ACTIVE",
          "REPOSITORY_PLUGINS_ACTIVE",
          "REPOSITORY_DISTILLERY_ACTIVE",
          "REPOSITORY_KNOWLEDGE_ACTIVE",
          "REPOSITORY_RECALL_ACTIVE",
          "PLUGIN_REPOSITORY_BUSY",
          "REPOSITORY_VCP_ACTIVE",
        ].includes(code),
      },
    };
  }
  dispatch(
    request: BackgroundJsRuntimeRequest,
    runtimeInfo: object
  ): Promise<BackgroundJsRuntimeResponse> {
    if (this.stopping)
      return Promise.resolve(
        this.failure(request, "RUNTIME_STOPPED", "后台服务正在退出，请稍后重试")
      );
    const task = this.admittedResponse(request, runtimeInfo);
    this.pending.add(task);
    const settled = () => {
      this.pending.delete(task);
    };
    void task.then(settled, settled);
    return task;
  }
  private withRestoredOwners<T>(action: () => Promise<T>): Promise<T> {
    const owners = [
      this.tasks,
      this.models,
      this.contexts,
      this.http,
      this.chatTranscriptionTasks,
    ].filter((owner) => owner !== undefined);
    const enter = (index: number): Promise<T> =>
      index === owners.length
        ? action()
        : owners[index]!.withRepositoryRestore(() => enter(index + 1));
    return enter(0);
  }
  private async admittedResponse(
    request: BackgroundJsRuntimeRequest,
    runtimeInfo: object
  ): Promise<BackgroundJsRuntimeResponse> {
    if (request.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION)
      return dispatchBackgroundRuntimeRequest(request, runtimeInfo);
    if (request.method === TOOL_HISTORY_METHOD) {
      const module = (request.payload as { module?: unknown } | null)?.module;
      const history =
        module === "smart-ocr" || module === "color-picker"
          ? this.histories?.[module]
          : undefined;
      if (!history)
        return this.failure(
          request,
          "HISTORY_UNAVAILABLE",
          "历史记录后台尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await history.call(request.payload),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError ? error.code : "HISTORY_FAILED",
          error instanceof ToolRuntimeError
            ? error.message
            : "历史记录无法读取或保存，请检查文件和目录权限后重试"
        );
      }
    }
    if (
      (INTERNAL_INSPECTOR_METHODS as readonly string[]).includes(request.method)
    ) {
      try {
        const payload = request.payload as {
          after?: number;
          enabled?: boolean;
          maxRecords?: number;
          id?: string;
        } | null;
        let result;
        switch (request.method) {
          case "inspector.internal.read":
            result = this.internalInspector.read(payload?.after);
            break;
          case "inspector.internal.configure":
            if (!payload) throw new TypeError("监控设置无效");
            result = this.internalInspector.configure(payload);
            break;
          case "inspector.internal.clear":
            result = this.internalInspector.clear();
            break;
          case "inspector.internal.delete":
            if (typeof payload?.id !== "string")
              throw new TypeError("记录 ID 无效");
            result = this.internalInspector.delete(payload.id);
            break;
        }
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          "INSPECTOR_INVALID_REQUEST",
          error instanceof Error ? error.message : "内置记录操作失败"
        );
      }
    }
    if (
      !this.backend ||
      [
        "runtime.ping",
        "runtime.getInfo",
        "formatter.formatPhp",
        ...callLogMethods,
        "sessions.importRepository",
        ...REPOSITORY_ARCHIVE_METHODS,
      ].includes(request.method)
    )
      return this.respond(request, runtimeInfo);
    try {
      return await this.backend.withRepositoryAccess(() =>
        this.respond(request, runtimeInfo)
      );
    } catch (error) {
      return this.failure(
        request,
        error instanceof ToolRuntimeError ||
          error instanceof RepositoryOwnerError
          ? error.code
          : "RUNTIME_INITIALIZATION_FAILED",
        error instanceof ToolRuntimeError ||
          error instanceof RepositoryOwnerError
          ? error.message
          : "业务后台尚未就绪，请检查恢复现场后重试或重启应用"
      );
    }
  }
  private async respond(
    request: BackgroundJsRuntimeRequest,
    runtimeInfo: object
  ): Promise<BackgroundJsRuntimeResponse> {
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      request.method === CHAT_TOPIC_METHOD
    ) {
      if (!this.chatMaintenance || !this.backend)
        return this.failure(
          request,
          "CONTEXT_UNAVAILABLE",
          "后台命名服务尚未连接"
        );
      try {
        const result = await this.chatMaintenance.nameSession(
          this.backend.sessions,
          request.payload,
          request.timeoutMs ?? 120_000
        );
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof SessionRepositoryError
            ? error.code
            : "TOPIC_NAMING_FAILED",
          error instanceof Error ? error.message : "生成会话标题失败"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (callLogMethods as readonly string[]).includes(request.method)
    ) {
      if (!this.callLogs)
        return this.failure(
          request,
          "CALL_LOG_UNAVAILABLE",
          "调用日志尚未连接，请重启应用"
        );
      try {
        const p = request.payload;
        const logs = this.callLogs;
        const handlers = {
          "callLogs.speedOverview": () => logs.speedOverview(p),
          "callLogs.speedDetail": () => logs.speedDetail(p),
          "callLogs.list": () => logs.list(p),
          "callLogs.get": () => logs.get(p),
          "callLogs.stats": () => logs.stats(p),
          "callLogs.rankings": () => logs.rankings(p),
          "callLogs.facets": () => logs.facets(p),
          "callLogs.getSettings": () => logs.getSettings(),
          "callLogs.updateSettings": () => logs.updateSettings(p),
          "callLogs.clear": () => logs.clear(p),
          "callLogs.export": () => logs.export(p),
        } satisfies Record<(typeof callLogMethods)[number], () => unknown>;
        const result =
          await handlers[request.method as (typeof callLogMethods)[number]]();
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError ? error.code : "CALL_LOG_FAILED",
          error instanceof ToolRuntimeError
            ? error.message
            : request.method === "callLogs.export"
              ? "导出失败，请检查目标目录权限和剩余空间后重试"
              : "无法访问调用日志，请检查应用数据目录权限和剩余空间后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      request.method === "ocr.listTesseractLanguages"
    ) {
      if (request.payload !== null)
        return this.failure(
          request,
          "OCR_LANGUAGE_QUERY_INVALID",
          "读取 OCR 语言包无需参数"
        );
      if (!this.chatTranscriptions)
        return this.failure(
          request,
          "OCR_UNAVAILABLE",
          "后台 OCR 服务尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.chatTranscriptions.listTesseractLanguages(),
        };
      } catch {
        return this.failure(
          request,
          "OCR_LANGUAGE_READ_FAILED",
          "无法读取 OCR 语言包，请检查应用资源后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (TRANSCRIPTION_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.transcriptions)
        return this.failure(
          request,
          "TRANSCRIPTION_UNAVAILABLE",
          "后台转写服务尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.transcriptions.call(
            request.method as keyof TranscriptionRpc,
            request.payload
          ),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError
            ? error.code
            : "TRANSCRIPTION_FAILED",
          error instanceof ToolRuntimeError
            ? error.message
            : "转写任务暂时无法读取或保存，请重试"
        );
      }
    }
    if (request.method === "formatter.formatPhp") {
      if (
        (request as { hostOwned?: boolean }).hostOwned !== true ||
        !this.phpFormatter
      )
        return this.failure(
          request,
          "METHOD_NOT_ALLOWED",
          "PHP 格式化服务尚未连接"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.phpFormatter.format(request.payload),
        };
      } catch (error) {
        return this.failure(
          request,
          "FORMAT_FAILED",
          error instanceof Error ? error.message : "PHP 格式化失败"
        );
      }
    }
    if (request.method === RECALL_BACKUP_HOST_METHOD) {
      if (
        request.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION ||
        (request as { hostOwned?: boolean }).hostOwned !== true ||
        !this.recallBackups
      )
        return this.failure(request, "METHOD_NOT_ALLOWED", "备份后台尚未连接");
      try {
        const { command, args, owner } = recallBackupRequest(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.recallBackups.run(command, args, owner),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError
            ? error.code
            : "RECALL_BACKUP_FAILED",
          error instanceof Error ? error.message : "备份操作失败"
        );
      }
    }
    if ((ASSET_HOST_METHODS as readonly string[]).includes(request.method)) {
      if (
        request.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION ||
        (request as { hostOwned?: boolean }).hostOwned !== true ||
        !this.assets
      )
        return this.failure(
          request,
          "METHOD_NOT_ALLOWED",
          "资产宿主方法不可用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.assets.callPrivate(
            request.method as AssetHostMethod,
            request.payload
          ),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError ? error.code : "ASSET_HOST_FAILED",
          error instanceof Error ? error.message : "后台资产操作失败"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_SEARCH_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatSearch)
        return this.failure(
          request,
          "CHAT_SEARCH_UNAVAILABLE",
          "后台搜索服务尚未连接，请重启应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.chatSearch.call(
            request.method as keyof ChatSearchRpc,
            request.payload
          ),
        };
      } catch (error) {
        const known =
          error instanceof ChatSearchError ||
          error instanceof ToolRuntimeError ||
          error instanceof AgentRepositoryError ||
          error instanceof SessionRepositoryError;
        return this.failure(
          request,
          known ? error.code : "CHAT_SEARCH_FAILED",
          known ? error.message : "搜索失败，请检查数据目录后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_INPUT_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatInput)
        return this.failure(
          request,
          "INPUT_COMPLETION_UNAVAILABLE",
          "后台输入补全服务尚未连接，请重启应用"
        );
      try {
        const result = await this.chatInput.call(
          request.method as keyof ChatInputRpc,
          request.payload
        );
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof ChatInputCompletionError ||
          error instanceof ToolRuntimeError ||
          error instanceof AgentRepositoryError;
        return this.failure(
          request,
          known ? error.code : "INPUT_COMPLETION_FAILED",
          known ? error.message : "输入补全失败，请检查模型设置后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      [...SUB_AGENT_METHODS, ...EXTERNAL_AGENT_METHODS].some(
        (method) => method === request.method
      )
    ) {
      if (!this.subAgents)
        return this.failure(
          request,
          "SUB_AGENT_UNAVAILABLE",
          "子任务服务尚未连接，请重启应用"
        );
      try {
        const external = request.method.startsWith("externalAgents.");
        const result = external
          ? await this.backend!.withRepositoryAccess(() =>
              this.subAgents!.external!.call(
                request.method as keyof ExternalAgentRpc,
                request.payload
              )
            )
          : await this.subAgents.call(
              request.method as keyof SubAgentRpc,
              request.payload
            );
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof SessionRepositoryError ||
          error instanceof AgentRepositoryError ||
          error instanceof ToolRuntimeError;
        return this.failure(
          request,
          known ? error.code : "SUB_AGENT_FAILED",
          known ? error.message : "子任务操作失败，请检查会话后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_GENERATION_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatGenerations)
        return this.failure(
          request,
          "CHAT_GENERATION_UNAVAILABLE",
          "后台生成服务尚未连接，请重新启动应用"
        );
      try {
        const result = await this.chatGenerations.call(
          request.method as keyof ChatGenerationRpc,
          request.payload
        );
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof SessionRepositoryError ||
          error instanceof AgentRepositoryError ||
          error instanceof UserProfileRepositoryError ||
          error instanceof ChatContextError ||
          error instanceof ContextDependencyError ||
          error instanceof KnowledgeAccessError ||
          error instanceof ToolRuntimeError;
        return this.failure(
          request,
          known ? error.code : "CHAT_GENERATION_FAILED",
          known ? error.message : "生成请求失败，请检查会话和模型设置后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_COMPRESSION_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatCompressions)
        return this.failure(
          request,
          "CONTEXT_UNAVAILABLE",
          "后台压缩服务尚未连接，请重新启动应用"
        );
      try {
        const result =
          request.method === "chat.submitCompression"
            ? await this.chatCompressions.submit(request.payload)
            : request.method === "chat.listCompressions"
              ? await this.chatCompressions.list(request.payload)
              : await this.chatCompressions.cancel(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof SessionRepositoryError ||
          error instanceof AgentRepositoryError ||
          error instanceof ContextDependencyError ||
          error instanceof ToolRuntimeError;
        return this.failure(
          request,
          known ? error.code : "COMPRESSION_FAILED",
          known ? error.message : "上下文压缩失败，请检查会话和模型设置后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_ATTACHMENT_TEXT_METHODS as readonly string[]).includes(
        request.method
      )
    ) {
      if (!this.chatAttachmentText)
        return this.failure(
          request,
          "CONTEXT_UNAVAILABLE",
          "后台附件读取服务尚未连接，请重新启动应用"
        );
      try {
        const result =
          request.method === "chat.readAttachmentText"
            ? await this.chatAttachmentText.read(request.payload)
            : this.chatAttachmentText.cancel(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof ChatContextError ||
          error instanceof ContextDependencyError;
        return this.failure(
          request,
          known ? error.code : "ATTACHMENT_READ_FAILED",
          known
            ? error.message
            : "附件文本无法读取，请检查资产库和文件权限后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_TOKEN_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatTokens)
        return this.failure(
          request,
          "CONTEXT_UNAVAILABLE",
          "后台统计服务尚未连接，请重新启动应用"
        );
      try {
        const result =
          request.method === "chat.measureInputTokens"
            ? await this.chatTokens.measureInput(request.payload)
            : request.method === "chat.updateTokenMetadata"
              ? await this.chatTokens.updateMetadata(request.payload)
              : this.chatTokens.cancel(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof ChatContextError ||
          error instanceof ContextDependencyError ||
          error instanceof SessionRepositoryError ||
          error instanceof AgentRepositoryError ||
          error instanceof UserProfileRepositoryError ||
          error instanceof ToolRuntimeError;
        return this.failure(
          request,
          known ? error.code : "TOKEN_MEASUREMENT_FAILED",
          known ? error.message : "Token 统计失败，请检查模型和附件后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (WORLDBOOK_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.worldbooks)
        return this.failure(
          request,
          "WORLDBOOK_UNAVAILABLE",
          "世界书后台尚未连接，请重新启动应用"
        );
      try {
        const payload = request.payload;
        if (request.method === "worldbooks.list" && payload !== null)
          throw new WorldbooksError(
            "WORLDBOOK_INVALID",
            "读取世界书列表时请勿附带执行参数"
          );
        if (
          request.method === "worldbooks.read" &&
          (!payload ||
            typeof payload !== "object" ||
            Array.isArray(payload) ||
            !("id" in payload) ||
            typeof payload.id !== "string")
        )
          throw new WorldbooksError(
            "WORLDBOOK_INVALID",
            "请提供有效的世界书标识"
          );
        const result =
          request.method === "worldbooks.list"
            ? await this.worldbooks.list()
            : request.method === "worldbooks.read"
              ? await this.worldbooks.read((payload as { id: string }).id)
              : await this.worldbooks.write(payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof WorldbooksError ? error.code : "WORLDBOOK_FAILED",
          error instanceof WorldbooksError
            ? error.message
            : "世界书无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (RECALL_WORKSPACE_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.recallWorkspace)
        return this.failure(
          request,
          "RECALL_WORKSPACE_UNAVAILABLE",
          "后台思绪集设置服务尚未连接，请重新启动应用"
        );
      try {
        if (
          request.method === "recall.readWorkspace" &&
          request.payload !== null
        )
          throw new JsonDocumentError(
            "RECALL_WORKSPACE_INVALID",
            "读取思绪集设置时请勿附带执行参数"
          );
        const result =
          request.method === "recall.readWorkspace"
            ? await this.recallWorkspace.read()
            : await this.recallWorkspace.save(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof JsonDocumentError
            ? error.code
            : "RECALL_WORKSPACE_FAILED",
          error instanceof JsonDocumentError
            ? error.message
            : "思绪集设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_SETTINGS_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatSettings)
        return this.failure(
          request,
          "CHAT_SETTINGS_UNAVAILABLE",
          "后台聊天设置服务尚未连接，请重新启动应用"
        );
      try {
        if (request.method === "chat.readSettings" && request.payload !== null)
          throw new JsonDocumentError(
            "CHAT_SETTINGS_INVALID",
            "读取聊天设置时请勿附带执行参数"
          );
        const result =
          request.method === "chat.readSettings"
            ? await this.chatSettings.read()
            : await this.chatSettings.save(request.payload);
        if (request.method === "chat.saveSettings")
          await this.backend?.tools.refreshApprovalTimeouts();
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof JsonDocumentError
            ? error.code
            : "CHAT_SETTINGS_FAILED",
          error instanceof JsonDocumentError
            ? error.message
            : "聊天设置无法读取或保存，请检查磁盘空间和目录权限后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_PIPELINE_SETTINGS_METHODS as readonly string[]).includes(
        request.method
      )
    ) {
      if (!this.chatPipelineSettings)
        return this.failure(
          request,
          "PIPELINE_SETTINGS_UNAVAILABLE",
          "后台上下文配置服务尚未连接，请重新启动应用"
        );
      try {
        if (
          request.method === "chat.readPipelineSettings" &&
          request.payload !== null
        )
          throw new JsonDocumentError(
            "PIPELINE_SETTINGS_INVALID",
            "读取上下文管道配置时请勿附带执行参数"
          );
        const result =
          request.method === "chat.readPipelineSettings"
            ? await this.chatPipelineSettings.read()
            : await this.chatPipelineSettings.save(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof JsonDocumentError
            ? error.code
            : "PIPELINE_SETTINGS_FAILED",
          error instanceof JsonDocumentError
            ? error.message
            : "上下文管道配置无法读取或保存，请检查配置文件和目录权限后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (CHAT_CONTEXT_METHODS as readonly string[]).includes(request.method)
    ) {
      if (!this.chatContexts)
        return this.failure(
          request,
          "CONTEXT_UNAVAILABLE",
          "后台上下文服务尚未连接，请重新启动应用"
        );
      try {
        const result =
          request.method === "chat.previewContext"
            ? await this.chatContexts.preview(request.payload)
            : this.chatContexts.cancel(request.payload);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        const known =
          error instanceof ChatContextError ||
          error instanceof ContextDependencyError ||
          error instanceof SessionRepositoryError ||
          error instanceof AgentRepositoryError ||
          error instanceof UserProfileRepositoryError ||
          error instanceof ToolRuntimeError;
        return this.failure(
          request,
          known ? error.code : "CONTEXT_PREVIEW_FAILED",
          known
            ? error.message
            : "上下文预览失败，请检查模型、附件和上下文配置后重试"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      (request.method.startsWith("repositories.") ||
        request.method.startsWith("tools.") ||
        request.method.startsWith("startup.") ||
        request.method.startsWith("plugins.") ||
        request.method.startsWith("agents.") ||
        request.method.startsWith("fileOperator.") ||
        request.method.startsWith("vcpTools.") ||
        request.method.startsWith("vcpSettings.") ||
        request.method === "vcpAdminPanel.open" ||
        request.method.startsWith("assetDescriptionSettings.") ||
        request.method.startsWith("assetSettings.") ||
        request.method.startsWith("approvalSettings.") ||
        request.method.startsWith("transcriptionSettings.") ||
        request.method.startsWith("distillerySettings.") ||
        request.method.startsWith("distilleryRecipes.") ||
        request.method.startsWith("distilleryCookies.") ||
        request.method.startsWith("vcpRuntime.") ||
        request.method.startsWith("vcpEmoticons.") ||
        request.method.startsWith("quickActions.") ||
        request.method.startsWith("userProfiles.") ||
        request.method.startsWith("sessions."))
    ) {
      if (!this.backend)
        return this.failure(
          request,
          "TOOL_SERVICE_UNAVAILABLE",
          "后台工具服务尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.backend.call(request.method, request.payload),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ToolRuntimeError ||
            error instanceof RepositoryOwnerError ||
            error instanceof AgentRepositoryError ||
            error instanceof UserProfileRepositoryError ||
            error instanceof SessionRepositoryError
            ? error.code
            : "TOOL_SERVICE_FAILED",
          error instanceof Error ? error.message : "后台工具服务执行失败"
        );
      }
    }
    if (
      request.protocolVersion === BACKGROUND_RUNTIME_PROTOCOL_VERSION &&
      request.method.startsWith("network.")
    ) {
      if (!this.http)
        return this.failure(
          request,
          "NETWORK_UNAVAILABLE",
          "后台网络能力尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: this.http.call(request.method, request.payload),
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ChannelTaskError ? error.code : "INVALID_REQUEST",
          error instanceof ChannelTaskError
            ? error.message
            : "网络请求参数无效，请检查请求配置后重试"
        );
      }
    }
    if (
      request.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION ||
      (!request.method.startsWith("configuration.") &&
        request.method !== "keys.call" &&
        ![
          "channels.getTaskInfo",
          "channels.submit",
          "channels.read",
          "channels.readDiagnostics",
          "channels.readOutput",
          "channels.prepareInput",
          "channels.writeInput",
          "channels.releaseInput",
          "channels.cancel",
          "channels.release",
          "channels.list",
        ].includes(request.method))
    )
      return dispatchBackgroundRuntimeRequest(request, runtimeInfo);
    if (request.method.startsWith("channels.")) {
      if (!this.tasks)
        return this.failure(
          request,
          "MODEL_SERVICE_UNAVAILABLE",
          "后台模型能力尚未连接，请重新启动应用"
        );
      try {
        await this.tasks.ready();
        let result;
        switch (request.method) {
          case "channels.getTaskInfo":
            result = this.tasks.info();
            break;
          case "channels.submit":
            result = await this.tasks.admit(request.payload);
            break;
          case "channels.read":
            result = this.tasks.read(request.payload);
            break;
          case "channels.prepareInput":
            result = this.tasks.prepareInput(request.payload);
            break;
          case "channels.writeInput":
            result = this.tasks.writeInput(request.payload);
            break;
          case "channels.releaseInput":
            result = this.tasks.releaseInput(request.payload);
            break;
          case "channels.readOutput":
            result = this.tasks.readOutput(request.payload);
            break;
          case "channels.readDiagnostics":
            result = this.tasks.readDiagnostics(request.payload);
            break;
          case "channels.cancel":
            result = this.tasks.cancel(request.payload);
            break;
          case "channels.release":
            result = await this.tasks.releasePersisted(request.payload);
            break;
          case "channels.list":
            result = this.tasks.list();
            break;
        }
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ChannelTaskError
            ? error.code
            : "CHANNEL_TASK_FAILED",
          error instanceof ChannelTaskError
            ? error.message
            : "渠道任务操作失败，请稍后重试"
        );
      }
    }
    if (request.method === "keys.call") {
      if (!this.keys)
        return this.failure(
          request,
          "CONFIGURATION_UNAVAILABLE",
          "渠道存储尚未连接，请重新启动应用"
        );
      try {
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result: await this.keys.run(request.payload),
        };
      } catch (error) {
        const invalid =
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "KEY_STATE_INVALID_REQUEST";
        return this.failure(
          request,
          invalid ? "INVALID_REQUEST" : "KEY_STATE_STORAGE_FAILED",
          invalid
            ? "密钥状态操作格式无效"
            : "密钥状态无法读取或保存，请检查配置文件和目录权限后重试"
        );
      }
    }
    if (
      ["configuration.prepareProbe", "configuration.releaseProbe"].includes(
        request.method
      )
    ) {
      if (!this.models)
        return this.failure(
          request,
          "MODEL_SERVICE_UNAVAILABLE",
          "后台检查能力尚未连接，请重启应用"
        );
      try {
        const input = request.payload as {
          profile?: unknown;
          probeId?: unknown;
        } | null;
        if (
          request.method === "configuration.releaseProbe" &&
          typeof input?.probeId !== "string"
        )
          throw new ChannelTaskError("INVALID_REQUEST", "检查引用格式无效");
        const result =
          request.method === "configuration.prepareProbe"
            ? this.probeDrafts.prepare(input?.profile)
            : (this.probeDrafts.release(input!.probeId as string) ?? null);
        return {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: request.id,
          ok: true,
          result,
        };
      } catch (error) {
        return this.failure(
          request,
          error instanceof ChannelTaskError ? error.code : "INVALID_REQUEST",
          error instanceof ChannelTaskError
            ? error.message
            : "检查配置无法读取，请重新发起检查"
        );
      }
    }
    if (!["configuration.load", "configuration.save"].includes(request.method))
      return this.failure(request, "METHOD_NOT_IMPLEMENTED", "后台方法未实现");
    if (!this.configuration)
      return this.failure(
        request,
        "CONFIGURATION_UNAVAILABLE",
        "渠道存储尚未连接，请重新启动应用"
      );
    try {
      let result;
      if (request.method === "configuration.load")
        result = await this.configuration.load();
      else {
        const input = request.payload as {
          profiles?: unknown;
          expectedRevision?: unknown;
        } | null;
        if (
          !input ||
          !Array.isArray(input.profiles) ||
          typeof input.expectedRevision !== "string" ||
          !input.expectedRevision
        )
          return this.failure(
            request,
            "INVALID_REQUEST",
            "渠道配置保存请求格式无效"
          );
        result = await this.configuration.save(
          input.profiles,
          input.expectedRevision
        );
      }
      return {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: request.id,
        ok: true,
        result,
      };
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "LLM_CONFIG_CONFLICT"
      )
        return this.failure(
          request,
          "LLM_CONFIG_CONFLICT",
          "渠道配置已更新，请刷新窗口后重新保存"
        );
      if (
        request.method === "configuration.save" &&
        (error instanceof TypeError ||
          (error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "LLM_CONFIG_INVALID"))
      )
        return this.failure(
          request,
          "INVALID_REQUEST",
          "渠道配置格式无效，请检查模型与渠道标识后重试"
        );
      // Storage/validation failures may contain credential-bearing data. Keep their causes local.
      return this.failure(
        request,
        "LLM_CONFIG_STORAGE_FAILED",
        "渠道配置无法读取或保存，请检查配置文件、备份和目录权限后重试"
      );
    }
  }
  shutdown(reason?: "restart"): Promise<void> {
    return (this.stopping ??= (async () => {
      this.phpFormatter?.stop();
      // Release held archive file scopes before draining operations queued behind their asset owner.
      await this.backend?.repositoryArchives.shutdown();
      await Promise.all(
        Object.values(this.histories ?? {}).map((history) => history.shutdown())
      );
      await this.recallBackups?.shutdown();
      this.probeDrafts.clear();
      await this.http?.shutdown();
      await this.subAgents?.shutdown();
      await this.chatCompressions?.shutdown(reason);
      await this.chatGenerations?.shutdown(reason);
      await this.chatSingleNodes?.shutdown(reason);
      await this.chatContexts?.shutdown();
      await this.chatAttachmentText?.shutdown();
      await this.chatTokens?.shutdown();
      await this.chatInput?.shutdown();
      await this.chatSearch?.shutdown();
      await this.chatTranscriptionTasks?.shutdown();
      await this.chatTranscriptions?.shutdown();
      await this.chatMaintenance?.shutdown();
      await this.chatPipelines?.shutdown();
      await this.chatSettings?.shutdown();
      await this.recallWorkspace?.shutdown();
      await this.chatPipelineSettings?.shutdown();
      await this.chatResponses?.shutdown();
      await Promise.all([
        this.tasks?.shutdown(),
        this.contexts?.shutdown(),
        this.backend?.shutdown(reason),
        this.assets?.shutdown(),
      ]);
      // Import/export tasks drain before their shared worldbook repository closes.
      await this.worldbooks?.shutdown();
      await this.models?.shutdown();
      this.callLogs?.stopExports();
      await Promise.allSettled([...this.pending]);
      await this.callLogs?.shutdown();
      await Promise.all([
        this.configuration?.shutdown(),
        this.keys?.shutdown(),
      ]);
    })());
  }
}
