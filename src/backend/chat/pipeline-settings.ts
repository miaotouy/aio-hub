import { agentModuleContributions } from "../../shared/agents/module-contributions";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  JsonDocumentFile,
  JsonDocumentError,
  dataObject,
  dataRevision,
  documentHash,
} from "../storage/json-document";
import {
  BUILTIN_CONTEXT_PROCESSORS,
  getBuiltinContextProcessorCatalogue,
} from "../../shared/chat/pipeline/processor-catalogue";
import { assertJson } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  ChatPipelineSettings,
  ChatPipelineSettingsSave,
  ChatPipelineSettingsSnapshot,
} from "../../shared/runtime/chat-pipeline-settings";
import type { ContextProcessorDescriptor } from "../../shared/chat/pipeline/types";
function ids(v: unknown): string[] {
  if (
    !Array.isArray(v) ||
    v.length > 512 ||
    v.some(
      (id) =>
        typeof id !== "string" ||
        !id ||
        id.length > 160 ||
        /[\x00-\x1f]/.test(id)
    ) ||
    new Set(v).size !== v.length
  )
    throw new JsonDocumentError(
      "PIPELINE_SETTINGS_INVALID",
      "上下文处理器列表无效，请重新加载配置"
    );
  return v;
}
export class ChatPipelineSettingsRepository {
  private file: JsonDocumentFile;
  constructor(
    root: string,
    private changed?: () => void,
    private extensions: () => ContextProcessorDescriptor[] = () => []
  ) {
    this.file = new JsonDocumentFile({
      root,
      file: "llm-chat/pipeline-settings.json",
      code: "PIPELINE_SETTINGS",
      label: "上下文管道设置",
      limit: 1024 ** 2,
    });
  }
  private catalogue() {
    return [...getBuiltinContextProcessorCatalogue(), ...this.extensions()]
      .map((p) => structuredClone(p))
      .sort((a, b) => a.priority - b.priority);
  }
  private snapshot(
    value: Record<string, unknown>
  ): ChatPipelineSettingsSnapshot {
    for (const key of ["enabledProcessorIds", "orderedProcessorIds"])
      if (value[key] !== undefined) ids(value[key]);
    const processors = this.catalogue();
    const known = new Set(processors.map((p) => p.id));
    const defaults = {
      enabledProcessorIds: processors
        .filter((p) => p.defaultEnabled !== false)
        .map((p) => p.id),
      orderedProcessorIds: processors.map((p) => p.id),
    };
    const saved = (value.enabledProcessorIds as string[] | undefined)?.filter(
      (id) => known.has(id)
    );
    // 0.7.1 writes version 1.0.0 and an empty list on first load. It runs the
    // defaults when none of the saved IDs resolve. New saves always include core IDs.
    const legacyDefault = value.version === "1.0.0" && saved?.length === 0;
    const enabled = [
      ...((legacyDefault ? undefined : saved) ?? defaults.enabledProcessorIds),
    ];
    const ordered = value.orderedProcessorIds as string[] | undefined;
    const orderedIds = [
      ...new Set([
        ...(ordered ?? []).filter((id) => known.has(id)),
        ...defaults.orderedProcessorIds,
      ]),
    ];
    // Older pipelines assembled presets before worldbook scanning. Worldbook
    // anchors now consume scan results during assembly, so migrate that order.
    if (value.version === undefined || value.version === "1.0.0") {
      const { sessionLoader, worldbookProcessor, injectionAssembler } =
        BUILTIN_CONTEXT_PROCESSORS;
      for (const [before, after] of [
        [sessionLoader.id, worldbookProcessor.id],
        [worldbookProcessor.id, injectionAssembler.id],
      ]) {
        if (orderedIds.indexOf(before) > orderedIds.indexOf(after)) {
          orderedIds.splice(orderedIds.indexOf(after), 1);
          orderedIds.splice(orderedIds.indexOf(before) + 1, 0, after);
        }
      }
    }
    // A newly registered module participates in older saved pipelines by default.
    for (const processor of agentModuleContributions.flatMap(
      (entry) => entry.processors
    )) {
      if (
        ordered?.length &&
        !ordered.includes(processor.id) &&
        processor.defaultEnabled !== false
      )
        enabled.push(processor.id);
    }
    const settings = {
      enabledProcessorIds: [
        ...new Set([
          ...enabled,
          ...processors.filter((p) => p.isCore).map((p) => p.id),
        ]),
      ],
      orderedProcessorIds: orderedIds,
    };
    return {
      processors: orderedIds.map((id, index) => ({
        ...processors.find((p) => p.id === id)!,
        priority: (index + 1) * 100,
      })),
      settings,
      defaults,
      revision: documentHash(settings),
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
        (k) => !["operationId", "expectedRevision", "settings"].includes(k)
      ) ||
      !isEntityId(value.operationId) ||
      !dataRevision(value.expectedRevision) ||
      !dataObject(value.settings) ||
      Object.keys(value.settings).some(
        (k) => !["enabledProcessorIds", "orderedProcessorIds"].includes(k)
      )
    )
      this.file.fail("INVALID", "请完整加载上下文管道配置后保存");
    const command = structuredClone(
      value
    ) as unknown as ChatPipelineSettingsSave;
    ids(command.settings.enabledProcessorIds);
    ids(command.settings.orderedProcessorIds);
    let verify = () => {};
    return this.file.transact(
      (value) => {
        const before = this.snapshot(value);
        if (before.revision !== command.expectedRevision)
          this.file.fail(
            "CONFLICT",
            "上下文管道已在其他窗口更新，请保留当前编辑并重新加载"
          );

        const known = new Set(before.processors.map((p) => p.id));
        if (
          [
            ...command.settings.enabledProcessorIds,
            ...command.settings.orderedProcessorIds,
          ].some((id) => !known.has(id)) ||
          command.settings.orderedProcessorIds.length !== known.size ||
          before.processors.some(
            (p) =>
              p.isCore && !command.settings.enabledProcessorIds.includes(p.id)
          )
        )
          this.file.fail("INVALID", "处理器目录已变化，请重新加载后保存");
        // Preserve unavailable plugin bindings until their backend owner is registered.
        const unknown = (field: keyof ChatPipelineSettings) =>
          ((value[field] as string[] | undefined) ?? []).filter(
            (id) => !known.has(id)
          );
        const next = {
          ...value,
          version: "1.1.0",
          enabledProcessorIds: [
            ...command.settings.enabledProcessorIds,
            ...unknown("enabledProcessorIds"),
          ],
          orderedProcessorIds: [
            ...command.settings.orderedProcessorIds,
            ...unknown("orderedProcessorIds"),
          ],
        };

        verify = () => {
          if (this.snapshot(value).revision !== before.revision)
            this.file.fail("CONFLICT", "处理器目录已变化，请重新加载后保存");
        };
        return { result: { revision: this.snapshot(next).revision }, next };
      },
      {
        committed: this.changed,
        verify: () => verify(),
        operation: {
          id: command.operationId,
          fingerprint: documentHash([
            command.expectedRevision,
            command.settings.enabledProcessorIds,
            command.settings.orderedProcessorIds,
          ]),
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
