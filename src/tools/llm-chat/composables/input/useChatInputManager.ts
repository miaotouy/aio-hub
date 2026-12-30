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

import type { VirtualTextAttachment } from "../../../../shared/chat/types/virtual-attachment";
import {
  activeSessionMentions,
  mentionMarker,
  newMentionKey,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import {
  cloneVirtualAttachments,
  normalizeVirtualAttachments,
} from "../../../../shared/chat/virtual-attachments";
import {
  loadChatInputDrafts,
  saveChatInputDrafts,
} from "../storage/useChatInputDraftStorage";
/**
 * 全局聊天输入管理器
 *
 * 功能：
 * - 管理输入框文本内容（全局单例）
 * - 管理附件列表（复用 useAttachmentManager）
 * - 支持聊天专用文件持久化
 * - 支持跨窗口同步
 *
 * 设计理念：
 * - 单例模式：确保主窗口和分离窗口共享同一份状态
 * - 自动持久化：文本内容变化自动保存到聊天草稿文件
 * - 自动同步：内容变化自动同步到其他窗口
 */

import { ref, watch, nextTick, computed, shallowReactive, type Ref } from "vue";
import { nanoid } from "nanoid";
import { listen } from "@/platform/native/events";
import { fileUriToPath } from "@/utils/fileDropPaths";
import { MIME_TYPE_MAP } from "@/utils/fileTypeMetadata";
import { getOrCreateInstance } from "@/utils/singleton";
import {
  useAttachmentManager,
  type AttachmentAddFailure,
  type UseAttachmentManagerReturn,
} from "../features/useAttachmentManager";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { registerSyncSource } from "@/composables/useStateSyncEngine";
import {
  calculateDiff,
  applyPatches,
  shouldUseDelta,
  VersionGenerator,
} from "@/utils/sync-helpers";
import { CHAT_STATE_KEYS } from "../../types/sync";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { deepEqual } from "@/utils/sync-helpers";
import type { Asset } from "@/types/asset-management";
import type {
  BaseMessage,
  StateSyncBatchPayload,
  StateSyncPayload,
  JsonPatchOperation,
} from "@/types/window-sync";
import type {
  ModelIdentifier,
  ThinkingOverride,
} from "../../../../shared/chat/llm";
import type { KnowledgeReference } from "@/shared/knowledge/types";
import { normalizeKnowledgeReference } from "@/shared/knowledge/reference";
import {
  generateAssetPlaceholder,
  generateUploadingPlaceholder,
} from "../../../../shared/chat/asset-placeholders";

const logger = createModuleLogger("ChatInputManager");
const errorHandler = createModuleErrorHandler("ChatInputManager");

const LEGACY_STORAGE_KEY = "llm-chat-input-draft";
const STORAGE_KEY = "llm-chat-input-drafts";
const FALLBACK_DRAFT_SESSION_ID = "__legacy_active__";

function cloneSessionMentions(
  text: string,
  mentions?: SessionMentions
): SessionMentions {
  return Object.fromEntries(
    Object.entries(activeSessionMentions(text, mentions)).map(
      ([key, { sessionId, label, pinnedLeafId, leafId }]) => [key, {
        sessionId,
        label,
        ...(pinnedLeafId && { pinnedLeafId }),
        ...(leafId && { leafId }),
      }]
    )
  );
}

/** 完整文件名优先，随后尝试已知后缀与同一行说明文字之间的边界。 */
function* pathConversionCandidates(rawPath: string): Generator<string> {
  yield rawPath;
  const extensionPattern = new RegExp(
    "\\.(?:" +
      Object.keys(MIME_TYPE_MAP)
        .sort((a, b) => b.length - a.length)
        .join("|") +
      ")(?![\\w.\\\\/-])",
    "gi"
  );
  // 从长到短尝试，保留文件名内部的后缀和空格，例如 old.md notes.txt。
  for (const match of Array.from(
    rawPath.matchAll(extensionPattern)
  ).reverse()) {
    const end = match.index + match[0].length;
    if (end < rawPath.length) yield rawPath.slice(0, end);
  }
}

/**
 * 持久化的状态结构
 */
export interface ChatInputDraft {
  virtualAttachments?: VirtualTextAttachment[];
  text: string;
  attachments: Asset[];
  knowledgeReference?: KnowledgeReference | null;
  sessionMentions?: SessionMentions;
  temporaryModel?: ModelIdentifier | null;
  temporaryThinking?: ThinkingOverride | null;
  continuationModel?: ModelIdentifier | null;
  timestamp: number;
}

export interface ChatInputDraftStorage {
  version: 3;
  activeSessionId: string | null;
  drafts: Record<string, ChatInputDraft>;
  draftClipboard?: ChatInputDraft | null;
}

interface ChatInputSyncState extends ChatInputDraft {
  sessionId: string | null;
  draftClipboard?: ChatInputDraft | null;
}

interface InlineImage {
  path: string;
  src: string;
  name: string;
}

/**
 * 聊天输入管理器类（单例）
 */
class ChatInputManager {
  public virtualAttachments: Ref<VirtualTextAttachment[]> = ref([]);
  public saveStatus = ref<"saved" | "saving" | "error">("saved");
  public ready: Promise<void> = Promise.resolve();
  private storageReady = false;
  private dirtyDraftKeys = new Set<string>();
  // 输入框文本
  public inputText: Ref<string> = ref("");
  // 最后已知的光标位置
  public lastCursorPosition: Ref<number> = ref(0);
  // 聚焦请求信号
  public focusRequest: Ref<number> = ref(0);
  // 编辑器引用，用于执行高性能替换
  private editorRef: any = null;
  // 临时指定的模型
  public temporaryModel: Ref<ModelIdentifier | null> = ref(null);
  public temporaryThinking: Ref<ThinkingOverride | null> = ref(null);
  // 续写指定的模型
  public continuationModel: Ref<ModelIdentifier | null> = ref(null);
  // 当前会话草稿的显式 Knowledge 引用
  public knowledgeReference: Ref<KnowledgeReference | null> = ref(null);
  public sessionMentions: Ref<SessionMentions> = ref({});
  // 全局草稿剪贴板
  public draftClipboard: Ref<ChatInputDraft | null> = ref(null);
  // 当前输入区绑定的会话；UI 仍消费上面的 ref，但 ref 内容来自该会话草稿
  public activeSessionId: Ref<string | null> = ref(null);
  private draftMap = shallowReactive(new Map<string, ChatInputDraft>());
  private isSwitchingDraft = false;
  readonly pendingInlineImages = ref(
    new Map<string, InlineImage & { selectedText: string }>()
  );
  // 重复选同一张图时共用一次导入，每个插入位置分别记录选中的文字。
  private inlineImageImports = new Map<
    string,
    { path: string; selections: Map<string, string> }
  >();
  private inlineImageIds = new Map<string, string>();
  private removedInlineImages = new Map<string, Asset>();

  readonly isProcessingAttachments = computed(
    () =>
      this.pendingInlineImages.value.size > 0 ||
      this.attachmentManager.isProcessing.value
  );

  // 用于跨窗口同步的状态对象（可写的 ref）
  public syncState: Ref<ChatInputSyncState> = ref({
    sessionId: null,
    text: "",
    attachments: [],
    temporaryModel: null,
    temporaryThinking: null,
    continuationModel: null,
    knowledgeReference: null,
    draftClipboard: null,
    timestamp: Date.now(),
  });

  // 附件管理器实例
  public attachmentManager: UseAttachmentManagerReturn;

  // 防抖保存计时器
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  // 浏览器刷新时同步提交最后一次输入，覆盖尚未执行的防抖保存。
  private flushBeforeUnload = () => {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveToStorageImmediate();
  };

  // 标记是否正在应用同步状态（避免循环更新）
  private isApplyingSyncState = false;

  // 记录最近一次本地编辑时间，用于拒绝迟到的初始同步覆盖首轮输入
  private lastLocalChangeAt = 0;

  // 窗口同步总线
  private bus = useWindowSyncBus();

  // 状态版本号
  private stateVersion = 0;

  // 上次同步的值
  private lastSyncedValue: ChatInputSyncState = {
    sessionId: null,
    text: "",
    attachments: [],
    temporaryModel: null,
    temporaryThinking: null,
    continuationModel: null,
    timestamp: Date.now(),
  };

  // 防抖推送计时器
  private pushTimer: ReturnType<typeof setTimeout> | null = null;

  // 扫描修复计时器（用于上传完成后）
  private scanFixTimer: ReturnType<typeof setTimeout> | null = null;

  // 输入变化的自愈扫描计时器
  private scanTimer: ReturnType<typeof setTimeout> | null = null;

  // 记录所有 oldId -> newId 的历史映射，供二次扫描使用
  private idUpdateLog: Map<string, string> = new Map();

  /**
   * 判断是否为临时 ID (NanoID 或包含 pending/importing)
   */
  private isTempId(id: string): boolean {
    return (
      id.length === 21 || id.includes("pending") || id.includes("importing")
    );
  }

  /**
   * 根据资产状态获取对应的占位符
   */
  private getPlaceholder(asset: Asset): string {
    // 优先使用 uploadingId 作为占位符标识
    if (asset.uploadingId) {
      // 如果资产还在导入中，显示上传中占位符
      if (
        asset.importStatus === "pending" ||
        asset.importStatus === "importing"
      ) {
        return generateUploadingPlaceholder(asset.uploadingId);
      }
      // 如果已完成导入且 ID 已经变了，使用正式占位符
      return generateAssetPlaceholder(asset.id);
    }
    // 回退逻辑：根据 ID 判定
    return this.isTempId(asset.id)
      ? generateUploadingPlaceholder(asset.id)
      : generateAssetPlaceholder(asset.id);
  }

  // 监听器清理函数
  private unlistenStateSync: (() => void) | null = null;
  private unlistenAssetImport: (() => void) | null = null;
  private unregisterSyncSource: (() => void) | null = null;
  private unlistenInputActions: (() => void) | null = null;

  constructor() {
    // 创建附件管理器
    this.attachmentManager = useAttachmentManager({
      maxCount: 100,
      maxFileSize: 50 * 1024 * 1024,
    });

    // 注册导入完成的回调，统一处理所有来源的占位符更新
    this.attachmentManager.onImportComplete((oldId, newAsset) => {
      const pending = this.inlineImageImports.get(oldId);
      if (pending) {
        this.inlineImageImports.delete(oldId);
        this.inlineImageIds.set(pending.path, newAsset.id);
        for (const [markerId, original] of pending.selections) {
          this.pendingInlineImages.value.delete(markerId);
          this.updatePlaceholderId(markerId, newAsset.id, original);
        }
        return;
      }
      logger.info("[ChatInputManager] 监听到资产导入完成，触发占位符更新", {
        oldId,
        newId: newAsset.id,
      });
      this.updatePlaceholderId(oldId, newAsset.id);
    });

    // 监听上传状态，当所有上传完成时，进行一次延迟扫描修复
    watch(this.attachmentManager.isProcessing, (isProcessing) => {
      if (!isProcessing) {
        if (this.scanFixTimer) clearTimeout(this.scanFixTimer);
        this.scanFixTimer = setTimeout(() => {
          this.scanAndFixPlaceholders();
        }, 1000); // 上传完成后 1s 进行二次检查
      }
    });

    // 从 localStorage 恢复状态
    this.restoreFromStorage();
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", this.flushBeforeUnload);
      window.addEventListener("pagehide", this.flushBeforeUnload);
    }

    // 初始化同步状态（从 attachmentManager 获取当前附件）
    this.syncState.value = {
      sessionId: this.activeSessionId.value,
      text: this.inputText.value,
      attachments: [...this.attachmentManager.attachments.value],
      virtualAttachments: cloneVirtualAttachments(
        this.virtualAttachments.value
      ),
      temporaryModel: this.temporaryModel.value,
      temporaryThinking: this.temporaryThinking.value,
      continuationModel: this.continuationModel.value,
      knowledgeReference: this.knowledgeReference.value,
      draftClipboard: this.draftClipboard.value,
      timestamp: Date.now(),
    };
    this.lastSyncedValue = {
      sessionId: this.activeSessionId.value,
      text: this.inputText.value,
      attachments: [...this.attachmentManager.attachments.value],
      virtualAttachments: cloneVirtualAttachments(
        this.virtualAttachments.value
      ),
      temporaryModel: this.temporaryModel.value,
      temporaryThinking: this.temporaryThinking.value,
      continuationModel: this.continuationModel.value,
      knowledgeReference: this.knowledgeReference.value,
      draftClipboard: this.draftClipboard.value,
      timestamp: Date.now(),
    };

    // 正文与会话提及通过同一个快照同步。
    watch([this.inputText, this.sessionMentions], ([newText]) => {
      if (!this.isApplyingSyncState && !this.isSwitchingDraft) {
        const mentions = this.currentSessionMentions();
        if (!deepEqual(mentions, this.sessionMentions.value))
          this.sessionMentions.value = mentions;
        this.reconcileInlineImages();
        this.markLocalChange();
        this.saveCurrentDraftSnapshot();
        this.syncState.value = {
          ...this.syncState.value,
          sessionId: this.activeSessionId.value,
          text: newText,
          sessionMentions: mentions,
          draftClipboard: this.draftClipboard.value,
          timestamp: Date.now(),
        };
        // 防抖推送到其他窗口
        this.debouncedPushState();

        // 【自愈机制】如果发现包含 uploading 占位符，尝试进行扫描修复
        // 这样即使在用户打字期间上传完成，也会在输入停顿后自动修复残留占位符
        if (newText.includes("file::uploading:")) {
          // 1. 立即尝试使用已有的日志进行一次同步替换（非正则，高性能）
          let replaced = false;
          let currentText = newText;
          for (const [oldId, newId] of this.idUpdateLog.entries()) {
            const uploadingPlaceholder = generateUploadingPlaceholder(oldId);
            const oldPlaceholder = generateAssetPlaceholder(oldId);
            const tags = [
              uploadingPlaceholder,
              oldPlaceholder,
              `【file::uploading:${oldId}】`,
              `【file::${oldId}】`,
            ];

            for (const tag of tags) {
              if (currentText.includes(tag)) {
                const realPlaceholder = generateAssetPlaceholder(newId);
                currentText = currentText.split(tag).join(realPlaceholder);
                replaced = true;
              }
            }
          }
          if (replaced) {
            this.inputText.value = currentText;
            logger.info("[inputText watch] 实时修复了残留占位符");
          }

          // 2. 依然保留防抖的全量扫描，作为兜底
          this.debouncedScanAndFix();
        }
      }
      this.debouncedSaveToStorage();
    }, { deep: true });

    // 监听附件变化，同步到 syncState 和 localStorage，并处理 ID 替换
    watch(
      () => this.attachmentManager.attachments.value,
      (newAttachments) => {
        // 自动维护 idUpdateLog 并触发实时替换
        newAttachments.forEach((asset) => {
          if (
            asset.uploadingId &&
            asset.id !== asset.uploadingId &&
            asset.importStatus === "complete"
          ) {
            if (!this.idUpdateLog.has(asset.uploadingId)) {
              logger.info(
                "[attachments watch] 检测到资产上传完成，准备替换占位符",
                {
                  oldId: asset.uploadingId,
                  newId: asset.id,
                }
              );
              // 关键：主动调用高性能替换方法
              this.updatePlaceholderId(asset.uploadingId, asset.id);
            }
          }
        });

        if (!this.isApplyingSyncState && !this.isSwitchingDraft) {
          this.reconcileInlineImages();
          this.markLocalChange();
          this.saveCurrentDraftSnapshot();
          this.syncState.value = {
            ...this.syncState.value,
            sessionId: this.activeSessionId.value,
            attachments: [...newAttachments],
            draftClipboard: this.draftClipboard.value,
            timestamp: Date.now(),
          };
          // 防抖推送到其他窗口
          this.debouncedPushState();
          // 附件变化也需要保存到 localStorage
          this.debouncedSaveToStorage();
        }
      },
      { deep: true }
    );

    watch(this.virtualAttachments, () => {
      if (this.isApplyingSyncState || this.isSwitchingDraft) return;
      this.reconcileInlineImages();
      this.markLocalChange();
      this.saveCurrentDraftSnapshot();
      this.syncState.value = {
        ...this.syncState.value,
        virtualAttachments: cloneVirtualAttachments(
          this.virtualAttachments.value
        ),
        timestamp: Date.now(),
      };
      this.debouncedPushState();
      this.debouncedSaveToStorage();
    });

    // 监听临时模型变化
    watch(this.temporaryModel, (newModel) => {
      if (!this.isApplyingSyncState && !this.isSwitchingDraft) {
        this.markLocalChange();
        this.saveCurrentDraftSnapshot();
        this.syncState.value = {
          ...this.syncState.value,
          sessionId: this.activeSessionId.value,
          temporaryModel: newModel,
          draftClipboard: this.draftClipboard.value,
          timestamp: Date.now(),
        };
        this.debouncedPushState();
      }
      this.debouncedSaveToStorage();
    });

    watch(
      this.temporaryThinking,
      () => {
        if (this.isApplyingSyncState || this.isSwitchingDraft) return;
        this.markLocalChange();
        this.saveCurrentDraftSnapshot();
        this.syncState.value = {
          ...this.syncState.value,
          temporaryThinking: this.temporaryThinking.value,
          timestamp: Date.now(),
        };
        this.debouncedPushState();
        this.debouncedSaveToStorage();
      },
      { deep: true }
    );

    // 监听续写模型变化
    watch(this.continuationModel, (newModel) => {
      if (!this.isApplyingSyncState && !this.isSwitchingDraft) {
        this.markLocalChange();
        this.saveCurrentDraftSnapshot();
        this.syncState.value = {
          ...this.syncState.value,
          sessionId: this.activeSessionId.value,
          continuationModel: newModel,
          draftClipboard: this.draftClipboard.value,
          timestamp: Date.now(),
        };
        this.debouncedPushState();
      }
      this.debouncedSaveToStorage();
    });

    watch(
      this.knowledgeReference,
      (newReference) => {
        if (!this.isApplyingSyncState && !this.isSwitchingDraft) {
          this.markLocalChange();
          this.saveCurrentDraftSnapshot();
          this.syncState.value = {
            ...this.syncState.value,
            sessionId: this.activeSessionId.value,
            knowledgeReference: normalizeKnowledgeReference(newReference),
            draftClipboard: this.draftClipboard.value,
            timestamp: Date.now(),
          };
          this.debouncedPushState();
        }
        this.debouncedSaveToStorage();
      },
      { deep: true }
    );

    // 监听 syncState 变化，同步回 inputText 和附件（来自其他窗口的更新）
    watch(
      this.syncState,
      (newState) => {
        const stateKey = this.getDraftKey(newState.sessionId);
        if (stateKey !== this.getActiveDraftKey()) {
          this.draftMap.set(stateKey, {
            text: newState.text || "",
            attachments: [...(newState.attachments || [])],
            virtualAttachments: normalizeVirtualAttachments(
              newState.virtualAttachments
            ),
            temporaryModel: newState.temporaryModel || null,
            temporaryThinking: newState.temporaryThinking
              ? { ...newState.temporaryThinking }
              : null,
            continuationModel: newState.continuationModel || null,
            knowledgeReference: normalizeKnowledgeReference(
              newState.knowledgeReference
            ),
            sessionMentions: cloneSessionMentions(
              newState.text || "",
              newState.sessionMentions
            ),
            timestamp: newState.timestamp || Date.now(),
          });
          this.debouncedSaveToStorage();
          return;
        }

        // 如果是本地修改导致的 syncState 变化（isApplyingSyncState 为 false 时触发的本地 push），
        // 我们不需要再同步回 inputText，否则会产生竞态
        if (
          !this.isApplyingSyncState &&
          newState.text === this.inputText.value &&
          deepEqual(
            newState.sessionMentions ?? {},
            this.currentSessionMentions()
          ) &&
          deepEqual(
            newState.virtualAttachments ?? [],
            this.virtualAttachments.value
          ) &&
          JSON.stringify(
            normalizeKnowledgeReference(newState.knowledgeReference)
          ) === JSON.stringify(this.knowledgeReference.value)
        ) {
          return;
        }

        this.isApplyingSyncState = true;

        // 同步文本
        // 只有当文本真的不同，且我们不是在处理本地修改时才同步
        if (newState.text !== this.inputText.value) {
          // 额外的保护：如果新值比旧值“旧”（比如包含 uploading 而当前已经替换了），且不是来自全量同步，则拒绝
          if (
            this.inputText.value.includes("file::") &&
            !this.inputText.value.includes("uploading:") &&
            newState.text.includes("uploading:")
          ) {
            logger.warn(
              "[syncState watch] 拒绝将已完成的占位符回滚为上传中状态"
            );
          } else {
            this.inputText.value = newState.text;
            logger.debug("从同步状态更新输入框", {
              textLength: newState.text.length,
            });
          }
        }
        if (newState.text === this.inputText.value)
          this.sessionMentions.value = cloneSessionMentions(
            newState.text,
            newState.sessionMentions
          );

        this.virtualAttachments.value = normalizeVirtualAttachments(
          newState.virtualAttachments
        );

        // 同步附件（使用智能合并，保留正在导入的资产引用）
        this.attachmentManager.syncAttachments(newState.attachments);

        // 同步临时模型
        if (
          JSON.stringify(newState.temporaryModel) !==
          JSON.stringify(this.temporaryModel.value)
        ) {
          this.temporaryModel.value = newState.temporaryModel || null;
          logger.debug("从同步状态更新临时模型", {
            model: newState.temporaryModel,
          });
        }

        this.temporaryThinking.value = newState.temporaryThinking
          ? { ...newState.temporaryThinking }
          : null;

        // 同步续写模型
        if (
          JSON.stringify(newState.continuationModel) !==
          JSON.stringify(this.continuationModel.value)
        ) {
          this.continuationModel.value = newState.continuationModel || null;
          logger.debug("从同步状态更新续写模型", {
            model: newState.continuationModel,
          });
        }

        const incomingReference = normalizeKnowledgeReference(
          newState.knowledgeReference
        );
        if (
          JSON.stringify(incomingReference) !==
          JSON.stringify(this.knowledgeReference.value)
        ) {
          this.knowledgeReference.value = incomingReference;
          logger.debug("从同步状态更新 Knowledge 引用", {
            libraryCount: incomingReference?.libraryIds.length || 0,
          });
        }

        // 同步草稿剪贴板
        if (
          JSON.stringify(newState.draftClipboard) !==
          JSON.stringify(this.draftClipboard.value)
        ) {
          this.draftClipboard.value = newState.draftClipboard || null;
          logger.debug("从同步状态更新草稿剪贴板", {
            hasClipboard: !!newState.draftClipboard,
          });
        }

        // 使用 nextTick 确保在 Vue 响应式更新循环结束后再重置标志位
        // 这可以防止由于同步操作触发的 watch 再次产生不必要的 pushState
        nextTick(() => {
          this.isApplyingSyncState = false;
        });
      },
      { deep: true }
    );

    // 监听全局资产导入完成事件（用于粘贴等直接导入场景的占位符替换）
    listen<Asset | { asset: Asset; tempId?: string }>(
      "asset-imported",
      (event) => {
        const payload = event.payload;
        const asset = "asset" in payload ? payload.asset : payload;
        const tempId =
          ("tempId" in payload ? payload.tempId : undefined) ||
          asset.uploadingId;
        if (
          tempId &&
          (asset.sourceModule === "llm-chat" ||
            asset.sourceModule === "llm-chat-paste")
        ) {
          logger.info(
            "[ChatInputManager] 收到全局资产导入事件，触发占位符更新",
            {
              tempId,
              newId: asset.id,
            }
          );
          this.updatePlaceholderId(tempId, asset.id);
        }
      }
    ).then((unlisten) => {
      this.unlistenAssetImport = unlisten;
    });

    // 监听来自其他窗口的状态同步
    const unlistenSingleStateSync = this.bus.onMessage<StateSyncPayload>(
      "state-sync",
      (payload, message) => {
        this.applyIncomingSyncPayload(payload, message);
      }
    );
    const unlistenBatchStateSync = this.bus.onMessage<StateSyncBatchPayload>(
      "state-sync-batch",
      (payload, message) => {
        const inputPayload = payload.states.find(
          (state) => state.stateType === CHAT_STATE_KEYS.INPUT_STATE
        );
        if (inputPayload) {
          this.applyIncomingSyncPayload(inputPayload, message);
        }
      }
    );
    this.unlistenStateSync = () => {
      unlistenSingleStateSync();
      unlistenBatchStateSync();
    };

    // 注册到全局同步源（仅主窗口和工具窗口）
    // 这样当有新窗口请求初始状态时，InputManager 也能自动响应
    if (
      this.bus.windowType === "main" ||
      this.bus.windowType === "detached-tool"
    ) {
      this.unregisterSyncSource = registerSyncSource({
        pushState: async (isFullSync, targetWindowLabel, silent) => {
          this.pushState(isFullSync, targetWindowLabel, silent);
        },
        getStatePayload: async (_isFullSync) => {
          this.saveCurrentDraftSnapshot();
          const newValue = this.syncState.value;
          const newVersion = VersionGenerator.next();
          return {
            stateType: CHAT_STATE_KEYS.INPUT_STATE,
            version: newVersion,
            isFull: true,
            data: newValue,
          };
        },
        stateKey: CHAT_STATE_KEYS.INPUT_STATE,
      });
    }

    this.ready = this.initializeDraftStorage();
    if (this.bus.windowType === "main") {
      this.unlistenInputActions =
        this.bus.onActionRequest?.(
          "llm-chat-input",
          async (
            action,
            params: {
              sessionId: string | null;
              original: VirtualTextAttachment | null;
              updated: VirtualTextAttachment;
              text?: string;
              expected?: string;
            }
          ) => {
            await this.ready;
            if (action === "flush-drafts") {
              await this.flushDrafts();
              return;
            }
            if (action === "companion-draft" && params.sessionId) {
              if (
                typeof params.text === "string" &&
                (params.expected === undefined ||
                  this.companionDraft(params.sessionId) === params.expected)
              )
                this.setCompanionDraft(params.sessionId, params.text);
              return this.companionDraft(params.sessionId);
            }
            if (action !== "commit-text") throw new Error("未知的输入操作");
            await this.commitVirtualAttachment(
              params.original,
              params.updated,
              params.sessionId
            );
            return cloneVirtualAttachments(
              this.getDraftSnapshot(params.sessionId).virtualAttachments
            );
          }
        ) ?? null;
    }
    logger.info("ChatInputManager 初始化完成，包含跨窗口同步");
  }

  private markLocalChange(): void {
    this.lastLocalChangeAt = Date.now();
    this.dirtyDraftKeys.add(this.getActiveDraftKey());
  }

  private getActiveDraftKey(): string {
    return this.activeSessionId.value || FALLBACK_DRAFT_SESSION_ID;
  }

  private createEmptyDraft(): ChatInputDraft {
    return {
      text: "",
      attachments: [],
      temporaryModel: null,
      temporaryThinking: null,
      continuationModel: null,
      knowledgeReference: null,
      timestamp: Date.now(),
    };
  }

  private cloneDraft(draft: ChatInputDraft): ChatInputDraft {
    const sessionMentions = cloneSessionMentions(
      draft.text || "",
      draft.sessionMentions
    );
    return {
      text: draft.text || "",
      attachments: [...(draft.attachments || [])],
      virtualAttachments: cloneVirtualAttachments(draft.virtualAttachments),
      temporaryModel: draft.temporaryModel || null,
      temporaryThinking: draft.temporaryThinking
        ? { ...draft.temporaryThinking }
        : null,
      continuationModel: draft.continuationModel || null,
      knowledgeReference: normalizeKnowledgeReference(draft.knowledgeReference),
      ...(Object.keys(sessionMentions).length > 0 ? { sessionMentions } : {}),
      timestamp: draft.timestamp || Date.now(),
    };
  }

  private getDraftKey(sessionId?: string | null): string {
    return sessionId || this.getActiveDraftKey();
  }

  private getDraft(sessionId?: string | null): ChatInputDraft {
    const key = this.getDraftKey(sessionId);
    const existing = this.draftMap.get(key);
    if (existing) return existing;

    const draft = this.createEmptyDraft();
    this.draftMap.set(key, draft);
    return draft;
  }

  private isEmptyDraft(draft: ChatInputDraft | undefined): boolean {
    if (!draft) return true;
    return (
      !draft.text &&
      (!draft.attachments || draft.attachments.length === 0) &&
      !draft.virtualAttachments?.length &&
      !draft.temporaryModel &&
      !draft.continuationModel &&
      !draft.knowledgeReference
    );
  }

  private saveCurrentDraftSnapshot(): void {
    const key = this.getActiveDraftKey();
    const sessionMentions = this.currentSessionMentions();
    this.draftMap.set(key, {
      text: this.inputText.value,
      attachments: [...this.attachmentManager.attachments.value],
      virtualAttachments: cloneVirtualAttachments(
        this.virtualAttachments.value
      ),
      temporaryModel: this.temporaryModel.value,
      temporaryThinking: this.temporaryThinking.value,
      continuationModel: this.continuationModel.value,
      knowledgeReference: normalizeKnowledgeReference(
        this.knowledgeReference.value
      ),
      ...(Object.keys(sessionMentions).length > 0 ? { sessionMentions } : {}),
      timestamp: Date.now(),
    });
  }

  private currentSessionMentions(): SessionMentions {
    return cloneSessionMentions(
      this.inputText.value,
      this.sessionMentions.value
    );
  }

  public setDraftTextWithSessionMentions(
    text: string,
    mentions: SessionMentions
  ): void {
    this.inputText.value = text;
    this.sessionMentions.value = cloneSessionMentions(text, mentions);
  }

  private updateDraft(
    sessionId: string | null | undefined,
    updater: (draft: ChatInputDraft) => ChatInputDraft | void
  ): void {
    const key = this.getDraftKey(sessionId);
    this.lastLocalChangeAt = Date.now();
    this.dirtyDraftKeys.add(key);
    const draft = this.cloneDraft(this.getDraft(key));
    const result = updater(draft);
    const nextDraft = result ? this.cloneDraft(result) : draft;
    nextDraft.timestamp = Date.now();
    this.draftMap.set(key, nextDraft);

    if (key === this.getActiveDraftKey()) {
      this.applyDraftToActiveRefs(nextDraft);
      this.debouncedSaveToStorage();
      this.debouncedPushState();
    } else {
      this.debouncedSaveToStorage();
      this.pushDraftState(key, nextDraft);
    }
  }

  private applyDraftToActiveRefs(draft: ChatInputDraft): void {
    this.isSwitchingDraft = true;
    this.isApplyingSyncState = true;
    try {
      this.inputText.value = draft.text || "";
      this.sessionMentions.value = cloneSessionMentions(
        this.inputText.value,
        draft.sessionMentions
      );
      this.virtualAttachments.value = cloneVirtualAttachments(
        draft.virtualAttachments
      );
      this.attachmentManager.syncAttachments([...(draft.attachments || [])]);
      this.reconcileInlineImages();
      this.temporaryModel.value = draft.temporaryModel || null;
      this.temporaryThinking.value = draft.temporaryThinking
        ? { ...draft.temporaryThinking }
        : null;
      this.continuationModel.value = draft.continuationModel || null;
      this.knowledgeReference.value = normalizeKnowledgeReference(
        draft.knowledgeReference
      );
      this.syncState.value = {
        sessionId: this.activeSessionId.value,
        text: this.inputText.value,
        attachments: [...this.attachmentManager.attachments.value],
        virtualAttachments: cloneVirtualAttachments(
          this.virtualAttachments.value
        ),
        temporaryModel: this.temporaryModel.value,
        temporaryThinking: this.temporaryThinking.value,
        continuationModel: this.continuationModel.value,
        knowledgeReference: this.knowledgeReference.value,
        sessionMentions: this.currentSessionMentions(),
        draftClipboard: this.draftClipboard.value,
        timestamp: draft.timestamp || Date.now(),
      };
    } finally {
      nextTick(() => {
        this.isApplyingSyncState = false;
        this.isSwitchingDraft = false;
      });
    }
  }

  private pushDraftState(
    sessionId: string | null,
    draft: ChatInputDraft
  ): void {
    this.syncState.value = {
      sessionId,
      ...this.cloneDraft(draft),
      draftClipboard: this.draftClipboard.value,
    };
    this.debouncedPushState();
  }

  public setActiveSessionId(sessionId: string | null): void {
    if (this.activeSessionId.value === sessionId) return;

    this.cancelInlineImageImports();
    this.inlineImageIds.clear();
    this.removedInlineImages.clear();
    this.saveCurrentDraftSnapshot();

    const legacyDraft = this.draftMap.get(FALLBACK_DRAFT_SESSION_ID);
    if (
      sessionId &&
      legacyDraft &&
      !this.isEmptyDraft(legacyDraft) &&
      this.isEmptyDraft(this.draftMap.get(sessionId))
    ) {
      this.draftMap.set(sessionId, this.cloneDraft(legacyDraft));
      this.draftMap.delete(FALLBACK_DRAFT_SESSION_ID);
      logger.info("已将旧输入草稿迁移到当前会话", { sessionId });
    }

    this.activeSessionId.value = sessionId;
    const draft = this.cloneDraft(this.getDraft(sessionId));
    this.applyDraftToActiveRefs(draft);
    this.saveToStorageImmediate();
    this.pushState(true, undefined, true);
  }

  /** Companion text shares draft storage, never the active editor's attachment/model state. */
  public companionDraft(childId: string) {
    return this.draftMap.get(`companion:${childId}`)?.text ?? "";
  }

  public setCompanionDraft(childId: string, text: string) {
    const key = `companion:${childId}`;
    this.dirtyDraftKeys.add(key);
    if (text) this.draftMap.set(key, { ...this.createEmptyDraft(), text });
    else this.draftMap.delete(key);
    if (this.bus.windowType === "main") this.debouncedSaveToStorage();
  }

  public getDraftSnapshot(sessionId?: string | null): ChatInputDraft {
    if (this.getDraftKey(sessionId) === this.getActiveDraftKey()) {
      this.saveCurrentDraftSnapshot();
    }
    return this.cloneDraft(this.getDraft(sessionId));
  }

  public mergeDraft(
    sessionId: string,
    restored: Partial<ChatInputDraft>
  ): void {
    this.saveCurrentDraftSnapshot();
    this.updateDraft(sessionId, (draft) => {
      const empty = this.isEmptyDraft(draft);
      let restoredText = restored.text ?? "";
      const restoredMentions = activeSessionMentions(
        restoredText,
        restored.sessionMentions
      );
      const mentions = { ...draft.sessionMentions };
      const used = { ...restoredMentions, ...mentions };
      for (const [key, binding] of Object.entries(restoredMentions)) {
        const marker = mentionMarker(key, binding.label);
        const pinnedLeafId = binding.pinnedLeafId ?? binding.leafId;
        const nextBinding = {
          sessionId: binding.sessionId,
          label: binding.label,
          ...(pinnedLeafId ? { pinnedLeafId } : {}),
        };
        if (deepEqual(mentions[key], nextBinding)) continue;
        const nextKey =
          Object.hasOwn(mentions, key) || draft.text.includes(marker)
            ? newMentionKey(used)
            : key;
        if (nextKey !== key) {
          restoredText = restoredText
            .split(marker)
            .join(mentionMarker(nextKey, binding.label));
        }
        used[nextKey] = mentions[nextKey] = nextBinding;
      }
      draft.text = [draft.text, restoredText].filter(Boolean).join("\n\n");
      draft.sessionMentions = mentions;
      const ids = new Set(draft.attachments.map((asset) => asset.id));
      draft.attachments.push(
        ...(restored.attachments ?? []).filter((asset) => !ids.has(asset.id))
      );
      draft.virtualAttachments = [
        ...(draft.virtualAttachments ?? []),
        ...cloneVirtualAttachments(restored.virtualAttachments, true),
      ];
      if (restored.knowledgeReference) {
        const current = draft.knowledgeReference;
        draft.knowledgeReference = normalizeKnowledgeReference(
          current
            ? {
                ...current,
                libraryIds: [
                  ...new Set([
                    ...current.libraryIds,
                    ...restored.knowledgeReference.libraryIds,
                  ]),
                ],
                libraries: [
                  ...current.libraries,
                  ...restored.knowledgeReference.libraries,
                ],
              }
            : restored.knowledgeReference
        );
      }
      if (empty && restored.temporaryModel) {
        draft.temporaryModel = restored.temporaryModel;
        draft.temporaryThinking = restored.temporaryThinking;
      }
    });
  }

  public moveDraftToSession(
    fromSessionId: string,
    toSessionId: string,
    mode: "move" | "copy"
  ): void {
    if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) return;

    if (fromSessionId === this.getActiveDraftKey()) {
      this.saveCurrentDraftSnapshot();
    }

    const fromDraft = this.cloneDraft(this.getDraft(fromSessionId));
    this.draftMap.set(toSessionId, {
      ...fromDraft,
      virtualAttachments: cloneVirtualAttachments(
        fromDraft.virtualAttachments,
        mode === "copy"
      ),
      timestamp: Date.now(),
    });

    if (mode === "move") {
      const sourceDraft = this.createEmptyDraft();
      this.draftMap.set(fromSessionId, sourceDraft);
      if (fromSessionId === this.getActiveDraftKey()) {
        this.applyDraftToActiveRefs(sourceDraft);
      }
    }

    if (toSessionId === this.getActiveDraftKey()) {
      this.applyDraftToActiveRefs(fromDraft);
    }

    this.saveToStorageImmediate();
    this.pushDraftState(toSessionId, fromDraft);
    logger.info("已转移输入草稿", { fromSessionId, toSessionId, mode });
  }

  public clearDraft(sessionId: string): void {
    this.dirtyDraftKeys.add(sessionId);
    this.draftMap.delete(sessionId);
    if (sessionId === this.getActiveDraftKey()) {
      this.cancelInlineImageImports();
      this.inlineImageIds.clear();
      this.removedInlineImages.clear();
      this.applyDraftToActiveRefs(this.createEmptyDraft());
    }
    this.saveToStorageImmediate();
  }

  public clearAllDrafts(): void {
    this.cancelInlineImageImports();
    this.inlineImageIds.clear();
    this.removedInlineImages.clear();
    for (const key of this.draftMap.keys()) this.dirtyDraftKeys.add(key);
    this.draftMap.clear();
    this.applyDraftToActiveRefs(this.createEmptyDraft());
    this.saveToStorageImmediate();
  }

  private applyIncomingSyncPayload(
    payload: StateSyncPayload,
    message?: BaseMessage<StateSyncPayload | StateSyncBatchPayload>
  ): void {
    if (payload.stateType !== CHAT_STATE_KEYS.INPUT_STATE) return;
    if (payload.version <= this.stateVersion) {
      logger.warn("收到旧版本状态，已忽略", {
        currentVersion: this.stateVersion,
        receivedVersion: payload.version,
      });
      return;
    }

    if (message && message.timestamp < this.lastLocalChangeAt) {
      logger.warn("收到早于本地输入的迟到输入状态，已忽略", {
        messageTimestamp: message.timestamp,
        lastLocalChangeAt: this.lastLocalChangeAt,
        version: payload.version,
      });
      return;
    }

    let incomingState: ChatInputSyncState;
    try {
      incomingState = payload.isFull
        ? (payload.data as ChatInputSyncState)
        : (applyPatches(
            this.syncState.value,
            payload.patches as JsonPatchOperation[]
          ) as ChatInputSyncState);
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "解析输入状态更新失败",
        showToUser: false,
      });
      return;
    }

    try {
      incomingState.virtualAttachments = normalizeVirtualAttachments(
        incomingState.virtualAttachments
      );
    } catch (error) {
      errorHandler.handle(error, {
        userMessage: "同步文本附件失败",
        showToUser: false,
      });
      return;
    }
    const incomingSessionKey = this.getDraftKey(incomingState.sessionId);
    const incomingDraft: ChatInputDraft = {
      text: incomingState.text || "",
      attachments: [...(incomingState.attachments || [])],
      virtualAttachments: normalizeVirtualAttachments(
        incomingState.virtualAttachments
      ),
      temporaryModel: incomingState.temporaryModel || null,
      temporaryThinking: incomingState.temporaryThinking
        ? { ...incomingState.temporaryThinking }
        : null,
      continuationModel: incomingState.continuationModel || null,
      knowledgeReference: normalizeKnowledgeReference(
        incomingState.knowledgeReference
      ),
      sessionMentions: cloneSessionMentions(
        incomingState.text || "",
        incomingState.sessionMentions
      ),
      timestamp: incomingState.timestamp || Date.now(),
    };

    this.dirtyDraftKeys.add(incomingSessionKey);
    this.draftMap.set(incomingSessionKey, incomingDraft);
    if (incomingSessionKey !== this.getActiveDraftKey()) {
      this.stateVersion = payload.version;
      this.lastSyncedValue = JSON.parse(JSON.stringify(incomingState));
      this.debouncedSaveToStorage();
      logger.info(
        `已应用${payload.isFull ? "全量" : "增量"}非当前会话输入状态`,
        {
          version: payload.version,
          sessionId: incomingState.sessionId,
          textLength: incomingDraft.text.length,
          attachmentCount: incomingDraft.attachments.length,
        }
      );
      return;
    }

    const hasLocalUnsyncedChanges = !deepEqual(
      this.syncState.value,
      this.lastSyncedValue
    );
    if (
      hasLocalUnsyncedChanges &&
      deepEqual(incomingState, this.lastSyncedValue)
    ) {
      logger.warn("收到会覆盖本地输入的旧输入快照，已忽略", {
        version: payload.version,
        localTextLength: this.syncState.value.text.length,
        incomingTextLength: incomingState.text.length,
      });
      return;
    }

    this.isApplyingSyncState = true;
    try {
      this.syncState.value = incomingState;
      logger.info(`已应用${payload.isFull ? "全量" : "增量"}输入状态`, {
        version: payload.version,
        textLength: this.syncState.value.text.length,
        attachmentCount: this.syncState.value.attachments.length,
      });
      this.stateVersion = payload.version;
      this.lastSyncedValue = JSON.parse(JSON.stringify(this.syncState.value));
      // Remote attachment-only changes may leave inputText unchanged; persist them explicitly.
      this.debouncedSaveToStorage();
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "应用输入状态更新失败",
        showToUser: false,
      });
    } finally {
      nextTick(() => {
        this.isApplyingSyncState = false;
      });
    }
  }

  /**
   * 防抖推送状态到其他窗口
   */
  public debouncedPushState(): void {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
    }

    this.pushTimer = setTimeout(() => {
      this.pushState();
    }, 100); // 100ms 防抖
  }

  /**
   * 推送状态到其他窗口
   */
  public pushState(
    isFullSync = false,
    targetWindowLabel?: string,
    silent = false
  ): Promise<void> | undefined {
    if (this.isApplyingSyncState) return;

    this.saveCurrentDraftSnapshot();
    const newValue = this.syncState.value;

    // 性能优化：如果数据没有变化，跳过同步计算
    if (!isFullSync && deepEqual(this.lastSyncedValue, newValue)) {
      return;
    }
    const newVersion = VersionGenerator.next();

    const shouldForceFullSync =
      isFullSync || !shouldUseDelta([], newValue, 0.5);

    let pushed: Promise<void>;
    if (shouldForceFullSync) {
      pushed = this.bus.syncState(
        CHAT_STATE_KEYS.INPUT_STATE,
        newValue,
        newVersion,
        true,
        targetWindowLabel
      );
      if (!silent)
        logger.debug("执行全量输入状态同步", {
          version: newVersion,
          targetWindow: targetWindowLabel,
        });
    } else {
      const patches = calculateDiff(this.lastSyncedValue, newValue);
      if (patches.length === 0) {
        if (!silent) logger.debug("输入状态无变化，跳过同步");
        return;
      }
      pushed = this.bus.syncState(
        CHAT_STATE_KEYS.INPUT_STATE,
        patches,
        newVersion,
        false,
        targetWindowLabel
      );
      if (!silent)
        logger.debug("执行增量输入状态同步", {
          version: newVersion,
          patchesCount: patches.length,
          targetWindow: targetWindowLabel,
        });
    }

    this.stateVersion = newVersion;
    // 使用序列化进行深拷贝以断开引用，虽然有开销但能确保后续对比准确
    // 仅在数据确实变化后执行一次，开销可控
    try {
      this.lastSyncedValue = JSON.parse(JSON.stringify(newValue));
    } catch (e) {
      logger.error("快照状态失败", e);
    }
    return pushed;
  }

  /**
   * 清理资源
   */
  destroy(): void {
    this.flushBeforeUnload();
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", this.flushBeforeUnload);
      window.removeEventListener("pagehide", this.flushBeforeUnload);
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
    }
    if (this.scanFixTimer) {
      clearTimeout(this.scanFixTimer);
    }
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
    }
    if (this.unlistenStateSync) {
      this.unlistenStateSync();
    }
    if (this.unlistenAssetImport) {
      this.unlistenAssetImport();
    }
    if (this.unregisterSyncSource) {
      this.unregisterSyncSource();
    }
    this.unlistenInputActions?.();
    this.idUpdateLog.clear();
    logger.info("ChatInputManager 已清理");
  }

  /**
   * 从 localStorage 恢复状态
   */
  private restoreFromStorage(): void {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const storage: ChatInputDraftStorage = JSON.parse(stored);
        if (storage?.drafts) {
          Object.entries(storage.drafts).forEach(([sessionId, draft]) => {
            this.draftMap.set(sessionId, this.cloneDraft(draft));
          });
          this.activeSessionId.value = storage.activeSessionId || null;
          this.draftClipboard.value = storage.draftClipboard || null;
          this.applyDraftToActiveRefs(this.getDraft(storage.activeSessionId));
          logger.info("从 localStorage 恢复会话级输入草稿", {
            draftCount: this.draftMap.size,
            activeSessionId: this.activeSessionId.value,
            hasClipboard: !!this.draftClipboard.value,
          });
          return;
        }
      }

      const legacyStored = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacyStored) {
        const legacyDraft: ChatInputDraft = JSON.parse(legacyStored);
        this.draftMap.set(
          FALLBACK_DRAFT_SESSION_ID,
          this.cloneDraft(legacyDraft)
        );
        this.applyDraftToActiveRefs(this.getDraft(FALLBACK_DRAFT_SESSION_ID));
        logger.info("已读取旧版输入草稿，等待首次会话绑定后迁移", {
          textLength: legacyDraft.text?.length || 0,
          attachmentCount: legacyDraft.attachments?.length || 0,
          timestamp: legacyDraft.timestamp,
        });
      }
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "恢复输入状态失败",
        showToUser: false,
      });
    }
  }

  /**
   * 保存状态到 localStorage（防抖）
   */
  private debouncedSaveToStorage(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }

    this.saveTimer = setTimeout(() => {
      this.saveToStorageImmediate();
    }, 300); // 300ms 防抖
  }

  /**
   * 立即保存状态到 localStorage
   */
  private buildDraftStorage(): ChatInputDraftStorage {
    this.saveCurrentDraftSnapshot();
    const drafts: Record<string, ChatInputDraft> = {};
    for (const [sessionId, draft] of this.draftMap) {
      if (!this.isEmptyDraft(draft)) drafts[sessionId] = this.cloneDraft(draft);
    }
    return {
      version: 3,
      activeSessionId: this.activeSessionId.value,
      drafts,
      draftClipboard: this.draftClipboard.value,
    };
  }

  private async initializeDraftStorage(): Promise<void> {
    if (this.bus.windowType !== "main") {
      this.storageReady = true;
      return;
    }
    try {
      const stored = await loadChatInputDrafts();
      if (stored) {
        const currentKey = this.getActiveDraftKey();
        this.saveCurrentDraftSnapshot();
        for (const [key, draft] of Object.entries(stored.drafts)) {
          if (!this.dirtyDraftKeys.has(key)) {
            this.draftMap.set(key, {
              ...this.cloneDraft(draft),
              virtualAttachments: normalizeVirtualAttachments(
                draft.virtualAttachments
              ),
            });
          }
        }
        // Binding selected by the live session store takes precedence over saved UI state.
        if (!this.draftClipboard.value)
          this.draftClipboard.value = stored.draftClipboard
            ? this.cloneDraft(stored.draftClipboard)
            : null;
        const legacy = this.draftMap.get(FALLBACK_DRAFT_SESSION_ID);
        if (
          currentKey !== FALLBACK_DRAFT_SESSION_ID &&
          legacy &&
          !this.draftMap.get(currentKey)?.text &&
          this.isEmptyDraft(this.draftMap.get(currentKey)) &&
          !this.dirtyDraftKeys.has(currentKey)
        ) {
          this.draftMap.set(currentKey, this.cloneDraft(legacy));
          this.draftMap.delete(FALLBACK_DRAFT_SESSION_ID);
        }
        if (!this.dirtyDraftKeys.has(currentKey))
          this.applyDraftToActiveRefs(this.getDraft(currentKey));
      }
      this.storageReady = true;
      if (this.bus.windowType === "main") {
        await saveChatInputDrafts(this.buildDraftStorage());
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
      this.pushState(true, undefined, true);
    } catch (error) {
      this.storageReady = false;
      this.saveStatus.value = "error";
      errorHandler.handle(error, {
        userMessage: "恢复输入草稿失败，请重试保存",
        showToUser: false,
      });
    }
  }

  public async flushDrafts(): Promise<void> {
    await this.ready;
    if (this.bus.windowType !== "main") {
      this.saveStatus.value = "saving";
      this.pushState(true, undefined, true);
      try {
        await this.bus.requestAction("llm-chat-input:flush-drafts", {});
        this.saveStatus.value = "saved";
      } catch (error) {
        this.saveStatus.value = "error";
        throw error;
      }
      return;
    }
    if (!this.storageReady) await this.initializeDraftStorage();
    if (!this.storageReady) {
      throw new Error("草稿存储尚未就绪，请重新打开应用后重试");
    }
    this.saveStatus.value = "saving";
    try {
      await saveChatInputDrafts(this.buildDraftStorage());
      this.saveStatus.value = "saved";
    } catch (error) {
      this.saveStatus.value = "error";
      throw error;
    }
  }

  private saveToStorageImmediate(): void {
    void this.flushDrafts().catch((error) => {
      errorHandler.handle(error, {
        userMessage: "草稿保存失败",
        showToUser: false,
      });
    });
  }

  public async commitVirtualAttachment(
    original: VirtualTextAttachment | null,
    updated: VirtualTextAttachment,
    sessionId?: string | null
  ): Promise<void> {
    if (this.bus.windowType !== "main") {
      const attachments = await this.bus.requestAction<
        unknown,
        VirtualTextAttachment[]
      >("llm-chat-input:commit-text", {
        sessionId: sessionId ?? this.activeSessionId.value,
        original,
        updated,
      });
      this.updateDraft(sessionId, (draft) => {
        draft.virtualAttachments = normalizeVirtualAttachments(attachments);
      });
      return;
    }
    if (original)
      await this.updateVirtualAttachment(original, updated, sessionId);
    else this.addVirtualAttachment(updated, sessionId);
    await this.flushDrafts();
  }

  public addVirtualAttachment(
    attachment: VirtualTextAttachment,
    sessionId?: string | null,
    position: "append" | "prepend" = "append"
  ): void {
    // 正文的 watch 在下一轮更新快照，附件操作先捕获本轮输入，避免旧草稿覆盖正文。
    if (this.getDraftKey(sessionId) === this.getActiveDraftKey()) {
      this.saveCurrentDraftSnapshot();
    }
    this.updateDraft(sessionId, (draft) => {
      const existing = draft.virtualAttachments?.find(
        (item) => item.id === attachment.id
      );
      if (existing && deepEqual(existing, attachment)) return;
      const attachments = draft.virtualAttachments ?? [];
      draft.virtualAttachments = normalizeVirtualAttachments(
        position === "prepend"
          ? [attachment, ...attachments]
          : [...attachments, attachment]
      );
    });
    this.saveToStorageImmediate();
  }

  public async updateVirtualAttachment(
    original: VirtualTextAttachment,
    updated: VirtualTextAttachment,
    sessionId?: string | null
  ): Promise<void> {
    this.updateDraft(sessionId, (draft) => {
      const current = draft.virtualAttachments?.find(
        (item) => item.id === original.id
      );
      if (current && deepEqual(current, updated)) return;
      if (
        !current ||
        current.text !== original.text ||
        current.title !== original.title
      ) {
        throw new Error("这份材料已在其他窗口修改，请复制当前内容后重新打开");
      }
      draft.virtualAttachments = normalizeVirtualAttachments(
        draft.virtualAttachments?.map((item) =>
          item.id === original.id ? updated : item
        )
      );
    });
    this.saveToStorageImmediate();
  }

  public removeVirtualAttachment(id: string, sessionId?: string | null): void {
    // Capture same-turn editor/file changes before replacing the active draft.
    if (this.getDraftKey(sessionId) === this.getActiveDraftKey()) {
      this.saveCurrentDraftSnapshot();
    }
    this.updateDraft(sessionId, (draft) => {
      draft.virtualAttachments = (draft.virtualAttachments ?? []).filter(
        (item) => item.id !== id
      );
    });
    this.saveToStorageImmediate();
  }

  public clearSubmittedDraft(
    sessionId: string,
    submitted: ChatInputDraft
  ): void {
    const current = this.getDraftSnapshot(sessionId);
    if (
      current.text !== submitted.text ||
      // 与发送命令一样按顺序核对资产 ID。导入时的临时字段可能在队列序列化时丢失。
      !deepEqual(
        current.attachments.map((asset) => asset.id),
        submitted.attachments.map((asset) => asset.id)
      ) ||
      !deepEqual(current.virtualAttachments, submitted.virtualAttachments) ||
      !deepEqual(current.knowledgeReference, submitted.knowledgeReference) ||
      !deepEqual(current.sessionMentions ?? {}, submitted.sessionMentions ?? {})
    )
      return;
    this.clear(sessionId);
  }

  /**
   * 向输入框添加内容
   */
  addContent(
    content: string,
    position: "append" | "prepend" = "append",
    sessionId?: string | null
  ): void {
    if (!content) return;

    const targetKey = this.getDraftKey(sessionId);
    if (targetKey !== this.getActiveDraftKey()) {
      this.updateDraft(sessionId, (draft) => {
        if (position === "append") {
          if (draft.text && !draft.text.endsWith("\n")) {
            draft.text += "\n";
          }
          draft.text += content;
        } else {
          const contentToAdd = content.endsWith("\n")
            ? content
            : content + "\n";
          draft.text = contentToAdd + draft.text;
        }
      });
      logger.info("添加内容到非当前会话输入草稿", {
        sessionId: targetKey,
        position,
        contentLength: content.length,
      });
      return;
    }

    if (position === "append") {
      // 如果已有内容且最后没有空行，添加换行
      if (this.inputText.value && !this.inputText.value.endsWith("\n")) {
        this.inputText.value += "\n";
      }
      this.inputText.value += content;
    } else {
      // 如果新内容最后没有换行，添加换行
      const contentToAdd = content.endsWith("\n") ? content : content + "\n";
      this.inputText.value = contentToAdd + this.inputText.value;
    }

    logger.info("添加内容到输入框", {
      position,
      contentLength: content.length,
      totalLength: this.inputText.value.length,
    });
  }

  /**
   * 设置输入框内容（完全覆盖）
   */
  setContent(content: string, sessionId?: string | null): void {
    const targetKey = this.getDraftKey(sessionId);
    if (targetKey !== this.getActiveDraftKey()) {
      this.updateDraft(sessionId, (draft) => {
        draft.text = content;
      });
      logger.info("设置非当前会话输入草稿", {
        sessionId: targetKey,
        contentLength: content.length,
      });
      return;
    }

    this.inputText.value = content;
    logger.info("设置输入框内容", { contentLength: content.length });
  }

  /**
   * 获取输入框内容
   */
  getContent(sessionId?: string | null): string {
    const targetKey = this.getDraftKey(sessionId);
    if (targetKey !== this.getActiveDraftKey()) {
      return this.getDraft(sessionId).text;
    }
    return this.inputText.value;
  }

  /**
   * 清空输入框和附件
   */
  clear(sessionId?: string | null): void {
    const targetKey = this.getDraftKey(sessionId);
    if (targetKey !== this.getActiveDraftKey()) {
      this.updateDraft(sessionId, (draft) => {
        draft.text = "";
        draft.attachments = [];
        draft.virtualAttachments = [];
        draft.knowledgeReference = null;
        draft.sessionMentions = {};
      });
      logger.info("清空非当前会话输入草稿和附件", { sessionId: targetKey });
      return;
    }

    this.cancelInlineImageImports();
    this.inlineImageIds.clear();
    this.removedInlineImages.clear();
    this.inputText.value = "";
    this.virtualAttachments.value = [];
    this.attachmentManager.clearAttachments();
    this.knowledgeReference.value = null;
    this.sessionMentions.value = {};
    this.saveCurrentDraftSnapshot();
    // 清空 ID 变更历史，避免内存泄漏
    this.idUpdateLog.clear();
    // 注意：临时模型不在此处清除，保持"粘性"，允许用户连续使用同一模型发送多条消息
    // 立即保存清空状态
    this.saveToStorageImmediate();
    logger.info("清空输入框、附件和 Knowledge 引用（保留临时模型）");
  }

  setKnowledgeReference(reference: KnowledgeReference | null): void {
    this.knowledgeReference.value = normalizeKnowledgeReference(reference);
  }

  removeKnowledgeLibrary(libraryId: string): void {
    const current = this.knowledgeReference.value;
    if (!current) return;
    const remainingIds = current.libraryIds.filter((id) => id !== libraryId);
    if (!remainingIds.length) {
      this.knowledgeReference.value = null;
      return;
    }
    this.knowledgeReference.value = {
      ...current,
      libraryIds: remainingIds,
      libraries: current.libraries.filter((item) => item.id !== libraryId),
    };
  }

  /**
   * 准备要插入的占位符文本（含前缀后缀换行逻辑）
   * @param assets 附件列表
   * @param cursorPosition 当前光标位置
   */
  preparePlaceholderInsert(
    assets: Asset[],
    cursorPosition: number,
    layout: "block" | "inline" = "block"
  ): { text: string; from: number; to: number } {
    if (assets.length === 0)
      return { text: "", from: cursorPosition, to: cursorPosition };

    const placeholders = assets.map((asset) => this.getPlaceholder(asset));
    if (layout === "inline")
      return {
        text: placeholders.join(""),
        from: cursorPosition,
        to: cursorPosition,
      };
    const placeholderText = placeholders.join("\n");

    const currentText = this.inputText.value;
    const pos = cursorPosition;

    const before = currentText.substring(0, pos);
    const after = currentText.substring(pos);

    const insertPrefix =
      before && !before.endsWith("\n") && !before.endsWith(" ") ? "\n" : "";
    const insertSuffix = after && !after.startsWith("\n") ? "\n" : "";
    return {
      text: insertPrefix + placeholderText + insertSuffix,
      from: pos,
      to: pos,
    };
  }

  async insertInlineImage(
    image: InlineImage,
    insert: (text: string, pending: boolean) => void,
    selectedText = ""
  ): Promise<string | undefined> {
    const inflight = Array.from(this.inlineImageImports).find(
      ([, pending]) => pending.path === image.path
    );
    if (inflight) {
      const [id, { selections }] = inflight;
      const markerId = selectedText || selections.get(id) ? nanoid() : id;
      selections.set(markerId, selectedText);
      this.pendingInlineImages.value.set(markerId, { ...image, selectedText });
      insert(generateUploadingPlaceholder(markerId), true);
      return;
    }
    const previousId = this.inlineImageIds.get(image.path);
    const existing =
      this.attachmentManager.attachments.value.find(
        (asset) => asset.id === previousId || asset.originalPath === image.path
      ) ?? (previousId ? this.removedInlineImages.get(previousId) : undefined);
    if (existing?.type === "image" && existing.importStatus !== "error") {
      insert(
        this.preparePlaceholderInsert([existing], 0, "inline").text,
        false
      );
      return;
    }

    const retryId =
      existing?.inlineOnly && existing.importStatus === "error"
        ? existing.id
        : undefined;
    if (retryId) this.attachmentManager.removeAttachmentById(retryId);
    if (this.attachmentManager.isFull.value)
      return `附件数量已达上限（${this.attachmentManager.maxCount} 个）`;

    const id = retryId ?? nanoid();
    const placeholder = generateUploadingPlaceholder(id);
    this.inlineImageImports.set(id, {
      path: image.path,
      selections: new Map([[id, selectedText]]),
    });
    this.pendingInlineImages.value.set(id, { ...image, selectedText });
    if (!retryId || !this.inputText.value.includes(placeholder))
      insert(placeholder, true);
    try {
      const [failure] = await this.attachmentManager.addAttachments(
        [image.path],
        {
          notify: false,
          inlineImage: { id, isCurrent: () => this.inlineImageImports.has(id) },
        }
      );
      if (!this.inlineImageImports.has(id)) return;
      if (failure) {
        this.cancelInlineImageImport(id);
        return failure.reason;
      }
    } catch (error) {
      if (!this.inlineImageImports.has(id)) return;
      this.cancelInlineImageImport(id);
      errorHandler.handle(error, { showToUser: false });
      return "图片导入失败，请重试";
    }
  }

  private cancelInlineImageImport(id: string): void {
    const pending = this.inlineImageImports.get(id);
    if (!pending) return;
    this.inlineImageImports.delete(id);
    this.attachmentManager.removeAttachmentById(id);
    for (const markerId of pending.selections.keys()) {
      this.pendingInlineImages.value.delete(markerId);
      this.removeInlinePreview(markerId);
    }
  }

  private removeInlinePreview(id: string): void {
    const marker = generateUploadingPlaceholder(id);
    this.replaceVirtualAttachmentTexts((text) => text.split(marker).join(""));
    const text = this.inputText.value;
    const positions: number[] = [];
    for (
      let start = text.indexOf(marker);
      start >= 0;
      start = text.indexOf(marker, start + marker.length)
    )
      positions.push(start);
    if (this.editorRef?.getValue?.() === text && this.editorRef.replaceRange) {
      for (const start of positions.reverse())
        this.editorRef.replaceRange("", start, start + marker.length, false);
      this.inputText.value = this.editorRef.getValue();
    } else if (positions.length) {
      this.inputText.value = text.split(marker).join("");
    }
  }

  cancelInlineImageImports(): void {
    for (const id of this.inlineImageImports.keys())
      this.cancelInlineImageImport(id);
  }

  private reconcileInlineImages(): void {
    const attached = this.attachmentManager.attachments.value.filter(
      (asset) => asset.inlineOnly
    );
    if (!attached.length && !this.removedInlineImages.size) return;
    const texts = [
      this.inputText.value,
      ...this.virtualAttachments.value.map((item) => item.text),
    ];
    const referenced = new Set<string>();
    for (const text of texts) {
      for (const [, id] of text.matchAll(
        /【file::(?:uploading:)?([^\s】]+)】/g
      )) {
        referenced.add(id);
        const realId = this.idUpdateLog.get(id);
        if (realId) referenced.add(realId);
      }
    }
    const isReferenced = (asset: Asset) =>
      referenced.has(asset.id) ||
      (!!asset.uploadingId && referenced.has(asset.uploadingId));
    for (const [id, asset] of this.removedInlineImages) {
      if (!isReferenced(asset)) continue;
      if (
        this.attachmentManager.attachments.value.some(
          (current) => current.id === id
        ) ||
        this.attachmentManager.addAsset(asset)
      )
        this.removedInlineImages.delete(id);
    }
    for (const asset of attached) {
      if (
        asset.importStatus === "pending" ||
        asset.importStatus === "importing" ||
        isReferenced(asset)
      )
        continue;
      this.removedInlineImages.set(asset.id, asset);
      this.attachmentManager.removeAttachmentById(asset.id);
    }
  }

  /**
   * 在当前光标位置插入资产占位符（直接修改 inputText）
   * 注意：在 UI 组件中建议优先使用 preparePlaceholderInsert + editor.insertText 以获得更好的光标体验
   */
  insertAssetPlaceholders(assets: Asset[], cursorPosition?: number): number {
    const pos =
      cursorPosition ??
      this.lastCursorPosition.value ??
      this.inputText.value.length;
    const { text, from, to } = this.preparePlaceholderInsert(assets, pos);
    if (!text) return pos;

    const currentText = this.inputText.value;
    this.inputText.value =
      currentText.substring(0, from) + text + currentText.substring(to);
    return from + text.length;
  }

  /**
   * 添加附件
   */
  async addAttachments(paths: string[]): Promise<void> {
    await this.attachmentManager.addAttachments(paths);
  }

  /**
   * 添加单个资产
   */
  addAsset(asset: Asset): boolean {
    return this.attachmentManager.addAsset(asset);
  }

  /**
   * 批量添加资产
   */
  addAssets(assets: Asset[]): number {
    return this.attachmentManager.addAssets(assets);
  }

  /** Replace text immutably so draft persistence and window sync observe the edit. */
  private replaceVirtualAttachmentTexts(
    transform: (text: string) => string
  ): boolean {
    let changed = false;
    const attachments = this.virtualAttachments.value.map((attachment) => {
      const text = transform(attachment.text);
      if (text === attachment.text) return attachment;
      changed = true;
      return { ...attachment, text };
    });
    if (changed) {
      // Capture same-turn body/file edits before updating the draft and its sync snapshot.
      this.saveCurrentDraftSnapshot();
      this.updateDraft(this.activeSessionId.value, (draft) => {
        draft.virtualAttachments = attachments;
      });
    }
    return changed;
  }

  /**
   * 扫描正文和文本附件中的本地路径并转换为附件占位符
   */
  async convertPathsToAttachments(): Promise<{
    successCount: number;
    failedCount: number;
    totalCount: number;
    failures: AttachmentAddFailure[];
  }> {
    const texts = [
      this.inputText.value,
      ...this.virtualAttachments.value.map((attachment) => attachment.text),
    ];
    const candidates = texts.flatMap((text) => {
      // 采用“锚点切割法”结合“行内贪婪匹配”来更准确地识别路径
      // 1. 识别文件 URI、Windows 盘符和独立行首的 POSIX 绝对路径。
      const anchors: { index: number; prefix: string }[] = [];
      const anchorRegex =
        /file:\/\/\/?(?:[a-zA-Z]:[\\/])?|[a-zA-Z]:[\\/]|^[ \t]*\/(?=[^/\s])/gim;
      let anchorMatch;
      while ((anchorMatch = anchorRegex.exec(text)) !== null) {
        const prefix = anchorMatch[0].trimStart();
        anchors.push({
          index: anchorMatch.index + anchorMatch[0].length - prefix.length,
          prefix,
        });
      }

      if (anchors.length === 0) return [];

      // 2. 从每个锚点向后提取候选路径
      const candidates: string[] = [];
      for (let i = 0; i < anchors.length; i++) {
        const start = anchors[i].index;
        // 截取到下一个锚点开始之前，或者文本结束
        const nextAnchorStart =
          i < anchors.length - 1 ? anchors[i + 1].index : text.length;
        let subText = text.substring(start, nextAnchorStart);

        // 关键：绝对不跨行匹配，截断到第一个换行符
        const lineEnd = subText.search(/\r?\n/);
        if (lineEnd !== -1) subText = subText.substring(0, lineEnd);

        // 单引号可用于包裹 HTML 属性，也可合法出现在路径名中。
        if (text[start - 1] === "'") {
          const quoteEnd = subText.indexOf("'");
          if (quoteEnd !== -1) subText = subText.substring(0, quoteEnd);
        }

        // 3. 在当前行片段中，从头开始匹配最长的合法路径部分
        // 排除掉常见的路径非法字符，允许空格但通常不以空格结尾
        const pathPartMatch = subText.match(
          /^(?:[^\s"<>|?*【】]+(?:\s+[^\s"<>|?*【】]+)*)/
        );
        if (pathPartMatch) {
          const candidate = pathPartMatch[0].trim();
          if (candidate) candidates.push(candidate);
        }
      }

      return candidates;
    });
    if (candidates.length === 0)
      return { successCount: 0, failedCount: 0, totalCount: 0, failures: [] };

    let successCount = 0;
    let failedCount = 0;
    const failures: AttachmentAddFailure[] = [];

    // 去重处理，避免重复转换同一路径
    const uniquePaths = Array.from(new Set(candidates));

    for (const rawPath of uniquePaths) {
      try {
        logger.info("[convertPaths] 处理路径", { rawPath });
        let targetAsset: Asset | undefined;
        let matchedPath = rawPath;
        let failureReason = "添加附件失败，请检查文件后重试";
        for (const candidate of pathConversionCandidates(rawPath)) {
          let cleanPath = /^file:/i.test(candidate)
            ? fileUriToPath(candidate)
            : candidate;
          if (!cleanPath) {
            failureReason = "文件路径格式无效";
            continue;
          }
          if (/^[a-z]:[\\/]/i.test(cleanPath))
            cleanPath = cleanPath.replace(/\//g, "\\");

          const beforeIds = new Set(
            this.attachmentManager.attachments.value.map((a) => a.id)
          );
          const rejected = await this.attachmentManager.addAttachments(
            [cleanPath],
            { notify: false }
          );
          const afterAssets = this.attachmentManager.attachments.value;
          targetAsset =
            afterAssets.find(
              (a) =>
                !beforeIds.has(a.id) &&
                (a.path === cleanPath ||
                  a.name === cleanPath.split(/[/\\]/).pop())
            ) || afterAssets.find((a) => a.path === cleanPath);
          if (targetAsset) {
            matchedPath = candidate;
            break;
          }
          if (candidate === rawPath && rejected?.[0]) {
            failureReason = rejected[0].reason;
          }
        }

        if (targetAsset) {
          logger.info("[convertPaths] 匹配到资产", {
            id: targetAsset.id,
            status: targetAsset.importStatus,
          });

          const placeholder = this.getPlaceholder(targetAsset);
          const replacePath = (text: string) =>
            text
              .split(rawPath)
              .join(placeholder + rawPath.slice(matchedPath.length));
          this.inputText.value = replacePath(this.inputText.value);
          this.replaceVirtualAttachmentTexts(replacePath);
          successCount++;
        } else {
          failedCount++;
          failures.push({
            path: rawPath,
            reason: failureReason,
          });
        }
      } catch (error) {
        logger.error("转换路径失败", error, { path: rawPath });
        failedCount++;
        failures.push({
          path: rawPath,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return {
      successCount,
      failedCount,
      totalCount: uniquePaths.length,
      failures,
    };
  }

  /**
   * 统一处理资产添加后的占位符插入和 ID 监听
   * 用于拖拽、粘贴、文件选择等场景
   *
   * @param addedAssets 新添加的资产列表
   * @param textareaRef 编辑器引用，用于插入文本
   * @param autoInsert 是否自动插入占位符
   */
  handleAssetsAddition(
    addedAssets: Asset[],
    textareaRef: any,
    autoInsert: boolean
  ): void {
    if (!autoInsert || addedAssets.length === 0) return;

    const cursorPos =
      textareaRef?.getSelectionRange()?.start ?? this.inputText.value.length;

    // 统一生成插入信息，内部会自动判断是普通占位符还是上传中占位符
    const insertInfo = this.preparePlaceholderInsert(addedAssets, cursorPos);
    if (insertInfo.text) {
      textareaRef?.insertText(insertInfo.text, insertInfo.from, insertInfo.to);

      // 关键：插入后立即同步一次 inputText，确保后续的 updatePlaceholderId 能找到内容
      if (this.editorRef && typeof this.editorRef.getValue === "function") {
        this.inputText.value = this.editorRef.getValue();
      }

      // 插入后立即触发一次扫描修复，防止插入的是 uploading 格式但资产其实已经上传完的情况
      // 使用 nextTick 确保编辑器内容已反映到 DOM/State
      setTimeout(() => {
        this.scanAndFixPlaceholders();
      }, 0);
    }
  }

  /**
   * 全量扫描并修复输入框中的占位符
   * 利用 idUpdateLog 中记录的历史映射，以及当前附件列表，对所有残留的 uploading 占位符进行二次替换
   * 主要用于应对上传完成时用户正在打字导致的 Vue 响应式竞态问题
   */
  /**
   * 防抖执行全量扫描修复
   */
  private debouncedScanAndFix(): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      this.scanAndFixPlaceholders();
    }, 300); // 300ms 延迟，避开用户连续输入的高频期
  }

  /**
   * 全量扫描并修复输入框中的占位符
   * 利用资产对象的 uploadingId 契约，对所有残留的 uploading 占位符进行二次替换
   * 主要用于应对上传完成时用户正在打字导致的 Vue 响应式竞态问题
   */
  scanAndFixPlaceholders(): void {
    const currentAttachments = this.attachmentManager.attachments.value;
    let fixedCount = 0;
    const fixText = (text: string): string => {
      if (!text.includes("file::uploading:")) return text;
      let updated = text;
      const replaceId = (oldId: string, newId: string) => {
        const uploadingPlaceholder = generateUploadingPlaceholder(oldId);
        if (updated.includes(uploadingPlaceholder)) {
          updated = updated
            .split(uploadingPlaceholder)
            .join(generateAssetPlaceholder(newId));
          fixedCount++;
        }
      };
      for (const asset of currentAttachments) {
        if (asset.uploadingId && asset.importStatus === "complete")
          replaceId(asset.uploadingId, asset.id);
      }
      for (const [oldId, newId] of this.idUpdateLog.entries())
        replaceId(oldId, newId);
      return updated;
    };

    this.inputText.value = fixText(this.inputText.value);
    this.replaceVirtualAttachmentTexts(fixText);
    if (fixedCount > 0) {
      logger.info("[scanAndFixPlaceholders] 二次扫描修复了残留占位符", {
        fixedCount,
        totalAttachments: currentAttachments.length,
        logEntries: this.idUpdateLog.size,
      });
    }
  }

  /**
   * 清理输入框中已不存在于附件列表中的占位符
   */
  cleanupInvalidPlaceholders(): { removedCount: number } {
    const text = this.inputText.value;
    if (!text.includes("file::")) return { removedCount: 0 };

    // 匹配 【file::ID】 或 【file::uploading:ID】
    const placeholderRegex = /【file::(?:uploading:)?([a-zA-Z0-9_-]+)】/g;
    const matches = Array.from(text.matchAll(placeholderRegex));
    if (matches.length === 0) return { removedCount: 0 };

    const currentAttachmentIds = new Set(
      this.attachmentManager.attachments.value.map((a) => a.id)
    );
    const currentUploadingIds = new Set(
      this.attachmentManager.attachments.value
        .map((a) => a.uploadingId)
        .filter(Boolean) as string[]
    );

    let newText = text;
    let removedCount = 0;

    // 找出所有在文本中但不在附件列表中的 ID
    const uniqueMatches = Array.from(new Set(matches.map((m) => m[0])));

    for (const fullTag of uniqueMatches) {
      // 提取 ID
      const idMatch = fullTag.match(
        /【file::(?:uploading:)?([a-zA-Z0-9_-]+)】/
      );
      if (!idMatch) continue;
      const id = idMatch[1];

      if (!currentAttachmentIds.has(id) && !currentUploadingIds.has(id)) {
        // 如果 ID 既不是当前资产 ID，也不是正在上传的 ID，则移除
        newText = newText.split(fullTag).join("");
        removedCount++;
      }
    }

    if (removedCount > 0) {
      // 清理可能产生的多余换行（连续两个换行转为一个）
      newText = newText.replace(/\n\n\n+/g, "\n\n");
      this.inputText.value = newText.trim();
      logger.info("[cleanupInvalidPlaceholders] 清理了无效占位符", {
        removedCount,
      });
    }

    return { removedCount };
  }

  /**
   * 注册编辑器实例，用于执行更精准的文本替换
   */
  public registerEditor(editor: any): void {
    this.editorRef = editor;
  }

  /**
   * 更新输入框中占位符的 asset ID
   * 优先匹配 uploading 格式的占位符，回退到普通格式
   * 用于 asset 导入完成后，临时 ID 变为真实 ID 时同步更新占位符
   */
  updatePlaceholderId(oldId: string, newId: string, original?: string): void {
    if (!oldId || !newId || oldId === newId) return;

    // 始终记录 ID 变更历史，供 scanAndFixPlaceholders 二次扫描使用
    if (!this.idUpdateLog.has(oldId)) {
      this.idUpdateLog.set(oldId, newId);
      logger.debug("[updatePlaceholderId] 记录 ID 映射", { oldId, newId });
    }

    const newPlaceholder = generateAssetPlaceholder(newId);

    // 执行替换的核心逻辑
    const doReplace = (isRetry = false) => {
      // 优先从编辑器获取最新文本，防止 Vue 响应式延迟
      const currentText =
        this.editorRef && typeof this.editorRef.getValue === "function"
          ? this.editorRef.getValue()
          : this.inputText.value;

      const uploadingPlaceholder = generateUploadingPlaceholder(oldId);
      const oldPlaceholder = generateAssetPlaceholder(oldId);
      // 仅在原文仍紧挨预览时替换选区，保留等待期间的其他编辑。
      const selectedPreview = original
        ? original + uploadingPlaceholder
        : undefined;
      const possibleTags = [
        ...(selectedPreview ? [selectedPreview] : []),
        uploadingPlaceholder,
        oldPlaceholder,
        `【file::uploading:${oldId}】`,
        `【file::${oldId}】`,
      ];

      const replacedInMaterials = this.replaceVirtualAttachmentTexts((text) =>
        possibleTags.reduce(
          (updated, tag) => updated.split(tag).join(newPlaceholder),
          text
        )
      );

      // 策略：如果编辑器存在，优先使用编辑器的静默替换能力（不移动光标），避免打断用户输入
      const useReplaceRange =
        this.editorRef && typeof this.editorRef.replaceRange === "function";
      const useInsertText =
        !useReplaceRange &&
        this.editorRef &&
        typeof this.editorRef.insertText === "function";

      if (useReplaceRange || useInsertText) {
        let replacedInEditor = false;

        // 注意：每次替换后文档内容和长度都会变化，所以必须在循环内重新获取最新文本
        for (const tag of possibleTags) {
          let loopText = this.editorRef.getValue();
          let pos = loopText.indexOf(tag);
          const selectedLength =
            tag === selectedPreview
              ? tag.length - uploadingPlaceholder.length
              : 0;

          while (pos !== -1) {
            if (useReplaceRange) {
              // 优先使用 replaceRange：不移动光标，不打断用户输入
              this.editorRef.replaceRange(
                newPlaceholder,
                pos,
                pos + tag.length,
                original === undefined,
                original === undefined ? undefined : selectedLength
              );
            } else {
              this.editorRef.insertText(newPlaceholder, pos, pos + tag.length);
            }
            replacedInEditor = true;

            // 替换后，重新获取文本并寻找下一个
            loopText = this.editorRef.getValue();
            // 从当前位置之后开始找，避免死循环（虽然 tag 已经被替换掉了，但严谨起见）
            pos = loopText.indexOf(tag, pos + newPlaceholder.length);
          }
        }

        if (replacedInEditor) {
          logger.info(
            `[updatePlaceholderId] 通过编辑器执行了局部替换${isRetry ? " (重试成功)" : ""}`,
            {
              oldId,
              newId,
            }
          );
          this.pushState(false, undefined, true);
          return true;
        }
      }

      // 兜底方案：直接修改 inputText.value
      let newText = currentText;
      let replaced = false;

      for (const tag of possibleTags) {
        if (newText.includes(tag)) {
          newText = newText.split(tag).join(newPlaceholder);
          replaced = true;
        }
      }

      if (replaced || replacedInMaterials) {
        if (replaced) this.inputText.value = newText;
        logger.info(
          `[updatePlaceholderId] 成功更新占位符 ID (兜底方案${isRetry ? " 重试成功" : ""})`,
          {
            oldId,
            newId,
          }
        );
        this.pushState(false, undefined, true);
      }
      return replaced || replacedInMaterials;
    };

    // 立即尝试替换
    const success = doReplace();

    // 如果失败，可能是因为 Vue 还没更新完 inputText (例如粘贴插入是异步的)，重试多次
    if (!success && original === undefined) {
      let retryCount = 0;
      const maxRetries = 20; // 进一步增加重试次数，覆盖更长的延迟
      const retryInterval = 150; // 稍微拉开间隔

      const retry = () => {
        retryCount++;
        if (doReplace(true)) {
          logger.info("[updatePlaceholderId] 延迟重试替换成功", {
            oldId,
            newId,
            retryCount,
          });
        } else if (retryCount < maxRetries) {
          // 在重试期间，如果发现 text 已经包含了目标占位符，说明可能已经被其他机制（如 watch）修好了
          if (this.inputText.value.includes(generateAssetPlaceholder(newId))) {
            logger.debug(
              "[updatePlaceholderId] 占位符已被其他机制修复，停止重试",
              { oldId, newId }
            );
            return;
          }
          setTimeout(retry, retryInterval);
        } else {
          // 最终失败不报错，因为自愈机制会在用户打字时处理
          logger.debug(
            "[updatePlaceholderId] 达到最大重试次数，仍未找到占位符（将由自愈机制在用户输入或二次扫描时修复）",
            {
              oldId,
              newId,
              currentTextLength: this.inputText.value.length,
            }
          );
        }
      };

      setTimeout(retry, retryInterval);
    }
  }

  /**
   * 移除附件
   * @returns 是否成功移除
   */
  removeAttachment(assetId: string): boolean {
    const beforeCount = this.attachmentManager.count.value;
    if (this.inlineImageImports.has(assetId))
      this.cancelInlineImageImport(assetId);
    else this.attachmentManager.removeAttachmentById(assetId);
    const afterCount = this.attachmentManager.count.value;
    return beforeCount > afterCount;
  }

  /**
   * 获取所有附件
   */
  getAttachments(): readonly Asset[] {
    return this.attachmentManager.attachments.value;
  }

  // ========== 临时模型操作 ==========
  setTemporaryModel(modelIdentifier: ModelIdentifier | null): void {
    this.saveCurrentDraftSnapshot();
    this.updateDraft(this.activeSessionId.value, (draft) => {
      if (!deepEqual(draft.temporaryModel, modelIdentifier))
        draft.temporaryThinking = null;
      draft.temporaryModel = modelIdentifier;
    });
  }

  setTemporaryThinking(value: ThinkingOverride | null): void {
    this.saveCurrentDraftSnapshot();
    this.updateDraft(this.activeSessionId.value, (draft) => {
      draft.temporaryThinking =
        draft.temporaryModel && value ? { ...value } : null;
    });
  }

  clearTemporaryModel(): void {
    this.setTemporaryModel(null);
  }

  // ========== 续写模型操作 ==========
  setContinuationModel(modelIdentifier: ModelIdentifier | null): void {
    this.continuationModel.value = modelIdentifier;
  }

  clearContinuationModel(): void {
    this.continuationModel.value = null;
  }

  // ========== 草稿剪贴板操作 ==========
  public cutDraft(sessionId?: string | null): void {
    const targetSessionId = sessionId || this.activeSessionId.value;
    if (this.getDraftKey(targetSessionId) === this.getActiveDraftKey())
      this.cancelInlineImageImports();
    this.saveCurrentDraftSnapshot();
    const currentDraft = this.getDraft(targetSessionId);

    if (this.isEmptyDraft(currentDraft)) {
      return;
    }

    this.draftClipboard.value = this.cloneDraft(currentDraft);
    this.clear(targetSessionId);

    this.syncState.value = {
      ...this.syncState.value,
      draftClipboard: this.draftClipboard.value,
    };
    this.debouncedPushState();
    this.saveToStorageImmediate();
  }

  public pasteDraft(sessionId?: string | null): void {
    if (!this.draftClipboard.value) return;

    const targetSessionId = sessionId || this.activeSessionId.value;
    if (this.getDraftKey(targetSessionId) === this.getActiveDraftKey())
      this.cancelInlineImageImports();
    const clipboard = this.cloneDraft(this.draftClipboard.value);

    this.updateDraft(targetSessionId, (draft) => {
      draft.text = clipboard.text;
      draft.attachments = [...clipboard.attachments];
      draft.virtualAttachments = cloneVirtualAttachments(
        clipboard.virtualAttachments,
        true
      );
      draft.temporaryModel = clipboard.temporaryModel;
      draft.temporaryThinking = clipboard.temporaryThinking;
      draft.continuationModel = clipboard.continuationModel;
      draft.knowledgeReference = normalizeKnowledgeReference(
        clipboard.knowledgeReference
      );
      draft.sessionMentions = clipboard.sessionMentions;
    });

    this.draftClipboard.value = null;

    this.syncState.value = {
      ...this.syncState.value,
      draftClipboard: null,
    };
    this.debouncedPushState();
    this.saveToStorageImmediate();
  }
}

/**
 * 使用聊天输入管理器（Composable）
 *
 * 这是一个全局单例，所有调用此函数的组件都会共享同一个状态。
 * 适用于主窗口和分离窗口的 MessageInput 组件。
 *
 * **跨窗口同步：**
 * - 主窗口和分离窗口共享同一份输入框内容
 * - 在任一窗口输入都会同步到另一个窗口
 * - 发送消息后清空状态会同步到所有窗口
 */
export function useChatInputManager() {
  const manager = getOrCreateInstance(
    "ChatInputManager",
    () => new ChatInputManager()
  );

  return {
    // ========== 输入框文本 ==========
    /** 输入框文本内容（响应式） */
    inputText: manager.inputText,
    virtualAttachments: manager.virtualAttachments,
    saveStatus: manager.saveStatus,
    ready: manager.ready,
    flushDrafts: manager.flushDrafts.bind(manager),
    commitVirtualAttachment: manager.commitVirtualAttachment.bind(manager),
    addVirtualAttachment: manager.addVirtualAttachment.bind(manager),
    updateVirtualAttachment: manager.updateVirtualAttachment.bind(manager),
    removeVirtualAttachment: manager.removeVirtualAttachment.bind(manager),
    clearSubmittedDraft: manager.clearSubmittedDraft.bind(manager),
    /** 临时指定的模型 */
    temporaryModel: manager.temporaryModel,
    temporaryThinking: manager.temporaryThinking,
    setTemporaryThinking: manager.setTemporaryThinking.bind(manager),
    /** 续写指定的模型 */
    continuationModel: manager.continuationModel,
    /** 当前草稿中的显式 Knowledge 引用 */
    knowledgeReference: manager.knowledgeReference,
    sessionMentions: manager.sessionMentions,
    setDraftTextWithSessionMentions:
      manager.setDraftTextWithSessionMentions.bind(manager),
    /** 当前绑定的会话 */
    activeSessionId: manager.activeSessionId,
    /** 切换输入区绑定会话 */
    setActiveSessionId: manager.setActiveSessionId.bind(manager),
    /** 获取指定会话草稿快照 */
    getDraftSnapshot: manager.getDraftSnapshot.bind(manager),
    companionDraft: manager.companionDraft.bind(manager),
    setCompanionDraft: manager.setCompanionDraft.bind(manager),
    mergeDraft: manager.mergeDraft.bind(manager),
    /** 转移或复制草稿到另一个会话 */
    moveDraftToSession: manager.moveDraftToSession.bind(manager),
    /** 删除指定会话草稿 */
    clearDraft: manager.clearDraft.bind(manager),
    /** 删除所有会话草稿 */
    clearAllDrafts: manager.clearAllDrafts.bind(manager),

    // ========== 附件管理 ==========
    /** 附件列表（只读） */
    attachments: manager.attachmentManager.attachments,
    pendingInlineImages: manager.pendingInlineImages,
    insertInlineImage: manager.insertInlineImage.bind(manager),
    cancelInlineImageImports: manager.cancelInlineImageImports.bind(manager),
    /** 是否正在处理附件 */
    isProcessingAttachments: manager.isProcessingAttachments,
    /** 是否有附件 */
    hasAttachments: computed(
      () =>
        manager.attachmentManager.hasAttachments.value ||
        manager.virtualAttachments.value.length > 0
    ),
    /** 附件数量 */
    attachmentCount: manager.attachmentManager.count,
    /** 附件是否已满 */
    isAttachmentsFull: manager.attachmentManager.isFull,
    /** 最大附件数量 */
    maxAttachmentCount: manager.attachmentManager.maxCount,

    // ========== 内容操作方法 ==========
    /** 向输入框添加内容 */
    addContent: manager.addContent.bind(manager),
    /** 设置输入框内容（完全覆盖） */
    setContent: manager.setContent.bind(manager),
    /** 获取输入框内容 */
    getContent: manager.getContent.bind(manager),
    /** 清空输入框和附件 */
    clear: manager.clear.bind(manager),
    /** 设置或清除显式 Knowledge 引用 */
    setKnowledgeReference: manager.setKnowledgeReference.bind(manager),
    /** 从显式 Knowledge 引用中移除一个资料库 */
    removeKnowledgeLibrary: manager.removeKnowledgeLibrary.bind(manager),
    /** 准备要插入的占位符信息 */
    preparePlaceholderInsert: manager.preparePlaceholderInsert.bind(manager),
    /** 直接插入占位符（修改状态） */
    insertAssetPlaceholders: manager.insertAssetPlaceholders.bind(manager),
    /** 转换文本中的路径为附件 */
    convertPathsToAttachments: manager.convertPathsToAttachments.bind(manager),
    /** 更新占位符中的 asset ID（临时 ID -> 真实 ID） */
    updatePlaceholderId: manager.updatePlaceholderId.bind(manager),
    /** 全量扫描并修复残留的 uploading 占位符（发送前兜底） */
    scanAndFixPlaceholders: manager.scanAndFixPlaceholders.bind(manager),
    /** 清理无效占位符 */
    cleanupInvalidPlaceholders:
      manager.cleanupInvalidPlaceholders.bind(manager),
    /** 更新最后已知的光标位置 */
    updateLastCursorPosition: (pos: number) =>
      (manager.lastCursorPosition.value = pos),
    /** 请求编辑器聚焦 */
    requestEditorFocus: () => manager.focusRequest.value++,
    /** 聚焦请求信号（只读） */
    focusRequest: manager.focusRequest,
    /** 统一处理资产添加后的占位符插入和 ID 监听 */
    handleAssetsAddition: manager.handleAssetsAddition.bind(manager),
    /** 注册编辑器实例 */
    registerEditor: manager.registerEditor.bind(manager),

    // ========== 附件操作方法 ==========
    /** 添加附件（从文件路径） */
    addAttachments: manager.addAttachments.bind(manager),
    /** 添加单个资产 */
    addAsset: manager.addAsset.bind(manager),
    /** 批量添加资产 */
    addAssets: manager.addAssets.bind(manager),
    /** 移除附件 */
    removeAttachment: manager.removeAttachment.bind(manager),
    /** 清空附件 */
    clearAttachments: () => {
      manager.cancelInlineImageImports();
      manager.attachmentManager.clearAttachments();
    },
    reorderAttachments: manager.attachmentManager.syncAttachments,
    /** 获取所有附件 */
    getAttachments: manager.getAttachments.bind(manager),

    // ========== 临时模型操作 ==========
    /** 设置临时模型 */
    setTemporaryModel: manager.setTemporaryModel.bind(manager),
    /** 清除临时模型 */
    clearTemporaryModel: manager.clearTemporaryModel.bind(manager),

    // ========== 续写模型操作 ==========
    /** 设置续写模型 */
    setContinuationModel: manager.setContinuationModel.bind(manager),
    /** 清除续写模型 */
    clearContinuationModel: manager.clearContinuationModel.bind(manager),

    // ========== 草稿剪贴板操作 ==========
    /** 草稿剪贴板（响应式） */
    draftClipboard: manager.draftClipboard,
    /** 剪切当前草稿到剪贴板 */
    cutDraft: manager.cutDraft.bind(manager),
    /** 从剪贴板粘贴草稿到当前会话 */
    pasteDraft: manager.pasteDraft.bind(manager),

    // 暴露给 useLlmChatSync 用于手动触发推送
    pushState: manager.pushState.bind(manager),
  };
}
