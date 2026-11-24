// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  JsonDocumentFile,
  dataObject,
  dataRevision,
  documentHash,
} from "../storage/json-document";
import { normalizeChatSettings } from "../../shared/chat/settings";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  ChatSettingsSave,
  ChatSettingsSnapshot,
} from "../../shared/runtime/chat-settings";
import { assertJson } from "../tools/types";
/** The same normalized saved content feeds every editor and new execution scope. */
export class ChatSettingsRepository {
  private file: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: "llm-chat/chat-settings.json",
      code: "CHAT_SETTINGS",
      label: "聊天设置",
      limit: 32 * 1024 ** 2,
    });
  }
  private settings(value: unknown) {
    try {
      return normalizeChatSettings(value);
    } catch {
      return this.file.fail("INVALID", "聊天设置字段格式无效，请检查输入");
    }
  }
  private snapshot(value: Record<string, unknown>): ChatSettingsSnapshot {
    const settings = this.settings(value);
    const toolbar = dataObject(value.uiPreferences)
      ? value.uiPreferences.inputToolbar
      : undefined;
    // A complete saved layout owns these choices; older partial layouts may still import window preferences.
    const complete =
      dataObject(toolbar) &&
      typeof toolbar.version === "number" &&
      toolbar.version >= 1 &&
      Array.isArray(toolbar.pinnedActionIds) &&
      Array.isArray(toolbar.statusIds) &&
      typeof toolbar.groupQuickActionsBySet === "boolean";
    return {
      settings,
      revision: documentHash(settings),
      ...(complete
        ? {}
        : {
            legacy: dataObject(toolbar)
              ? {
                  inputToolbar: toolbar as unknown as NonNullable<
                    ChatSettingsSnapshot["legacy"]
                  >["inputToolbar"],
                }
              : {},
          }),
    };
  }
  async read(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { value } = await this.file.read();
    signal?.throwIfAborted();
    return this.snapshot(value);
  }
  async save(value: unknown) {
    this.file.assertOpen();
    assertJson(value);
    if (
      !dataObject(value) ||
      Object.keys(value).some(
        (key) => !["operationId", "expectedRevision", "settings"].includes(key)
      ) ||
      !isEntityId(value.operationId) ||
      !dataRevision(value.expectedRevision) ||
      !dataObject(value.settings)
    )
      this.file.fail("INVALID", "请完整加载聊天设置后保存");
    const command = structuredClone(value) as unknown as ChatSettingsSave;
    const settings = this.settings(command.settings);
    if (
      Object.keys(command.settings).some(
        (key) => !Object.prototype.hasOwnProperty.call(settings, key)
      )
    )
      this.file.fail("INVALID", "聊天设置包含未知字段，请重新加载");
    return this.file.transact(
      (document) => {
        if (this.snapshot(document).revision !== command.expectedRevision)
          this.file.fail(
            "CONFLICT",
            "聊天设置已在其他窗口更新，请保留当前编辑并重新加载"
          );
        const next = {
          ...document,
          ...settings,
          version: document.version ?? "1.1.0",
        };
        return { result: { revision: this.snapshot(next).revision }, next };
      },
      {
        committed: this.changed,
        operation: {
          id: command.operationId,
          fingerprint: documentHash([command.expectedRevision, settings]),
        },
      }
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring, this.changed);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.snapshot(value));
  }
  shutdown() {
    return this.file.shutdown();
  }
}
