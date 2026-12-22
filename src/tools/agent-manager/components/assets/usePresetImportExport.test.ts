import {
  getMessageText,
  textMessageParts,
} from "../../../../shared/chat/content";
import { afterEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { readText, writeText } from "@/platform/native/clipboard";
import { save } from "@/platform/native/dialog";
import { writeTextFile } from "@/platform/native/fs";

import { customMessage } from "@/utils/customMessage";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import { usePresetImportExport } from "./usePresetImportExport";
import {
  isChatHistoryDisabled,
  PRESET_SOURCE_ANCHORS,
  type PresetSourceAnchor,
} from "@/shared/chat/anchors";

vi.mock("@/tools/llm-chat/composables/ui/useAnchorRegistry", () => ({
  useAnchorRegistry: () => ({ hasAnchor: () => false }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
const confirmOverwrite = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("element-plus", () => ({
  ElMessageBox: { confirm: confirmOverwrite },
}));
afterEach(() => vi.clearAllMocks());
const original = (): ChatMessageNode[] =>
  [
    {
      id: "ordinary",
      role: "system",
      content: textMessageParts(
        "  <description>Literal</description>\r\n{{CHAR}} <user> "
      ),
    },
    {
      id: "composed",
      role: "system",
      content: textMessageParts(""),
      presetComposition: {
        version: 1,
        separator: "\r\n",
        parts: [
          {
            id: "text",
            kind: "choice",
            selectedOptionId: "text-version",
            options: [
              {
                id: "text-version",
                content: "<scenario>Literal</scenario> {{WORLD}}",
              },
            ],
          },
          {
            id: "choice",
            kind: "choice",
            selectedOptionId: "a",
            options: [
              { id: "a", content: "<user> {{CHAR}}" },
              { id: "b", content: "  <description>Inactive</description>\r\n" },
            ],
          },
        ],
      },
    },
  ] as ChatMessageNode[];
function createImporter(
  messages: ChatMessageNode[] = [],
  sources: PresetSourceAnchor[] = []
) {
  const localMessages = ref(messages);
  const presetSources = ref(sources);
  const presetGroups = ref<PresetMessageGroup[]>([]);
  const sync = vi.fn();
  const moduleConfig = ref<
    import("@/shared/agents/module-contributions").AgentModuleConfig
  >({});
  const api = usePresetImportExport({
    localMessages,
    presetGroups,
    presetSources,
    moduleConfig,
    agentName: ref("Agent"),
    importFileInput: ref<HTMLInputElement | null>(null),
    onSyncToParent: sync,
  });
  return {
    ...api,
    localMessages,
    presetSources,
    presetGroups,
    moduleConfig,
    sync,
  };
}
async function importFile(
  api: ReturnType<typeof createImporter>,
  text: string
) {
  const input = { files: [{ text: async () => text }], value: "preset.json" };
  await api.handleFileSelected({ target: input } as unknown as Event);
  expect(input.value).toBe("");
}

function structuralMessages() {
  const profile: ChatMessageNode = {
    ...original()[0],
    id: "profile",
    type: "user_profile",
    content: textMessageParts("  {{user}}\n{{persona}}  "),
    isEnabled: false,
    role: "user",
  };
  const history: ChatMessageNode = {
    ...profile,
    id: "history",
    type: "chat_history",
    role: "system",
    content: [],
  };
  return { profile, history };
}

it.each(["json", "yaml"] as const)(
  "round-trips structural anchors through %s file export and import without preset sources",
  async (format) => {
    const { profile, history } = structuralMessages();
    const source = createImporter([
      { ...profile, metadata: { userProfileId: "source-local-profile" } },
      original()[0],
      history,
      original()[1],
    ]);
    vi.mocked(save).mockResolvedValue(`preset.${format}`);
    await source.handleExport(format);
    const [file, exported] = vi.mocked(writeTextFile).mock.lastCall!;
    expect(file).toBe(`preset.${format}`);
    expect(exported).not.toContain("source-local-profile");
    const target = createImporter([
      { ...history, isEnabled: true },
      {
        ...profile,
        role: "system",
        isEnabled: true,
        content: textMessageParts("target template"),
        metadata: { userProfileId: "target-local-profile" },
      },
    ]);
    confirmOverwrite.mockResolvedValueOnce("confirm");
    await importFile(target, exported);
    expect(target.localMessages.value).toEqual([
      { ...profile, metadata: { userProfileId: "target-local-profile" } },
      original()[0],
      history,
      original()[1],
    ]);
    expect(isChatHistoryDisabled(target.localMessages.value)).toBe(true);
    expect(target.presetSources.value).toEqual([]);
    expect(target.sync).toHaveBeenCalledTimes(1);
  }
);

it("preserves a composed profile template natively and flattens its current choice for compatible export", async () => {
  const { profile, history } = structuralMessages();
  const template = {
    ...profile,
    content: [],
    presetComposition: original()[1].presetComposition,
  };
  const source = createImporter([template, original()[0], history]);
  await source.handleCopy();
  const native = vi.mocked(writeText).mock.lastCall![0];
  expect(JSON.parse(native)).toMatchObject({
    version: 3,
    requiredFeatures: ["preset-composition-v1"],
  });
  vi.mocked(readText).mockResolvedValueOnce(native);
  const target = createImporter();
  await target.handlePaste();
  expect(target.localMessages.value[0]).toMatchObject({
    type: "user_profile",
    presetComposition: template.presetComposition,
  });

  vi.mocked(save).mockResolvedValueOnce("compatible.json");
  await source.handleExport("current-json");
  const compatible = vi.mocked(writeTextFile).mock.lastCall![1];
  expect(JSON.parse(compatible).version).toBe(2);
  expect(JSON.parse(compatible).requiredFeatures).toBeUndefined();
  const imported = createImporter();
  await importFile(imported, compatible);
  expect(imported.localMessages.value.map((message) => message.type)).toEqual([
    "user_profile",
    undefined,
    "chat_history",
  ]);
  expect(imported.localMessages.value[0]).toMatchObject({
    role: "user",
    isEnabled: false,
  });
  expect(imported.localMessages.value[0].presetComposition).toBeUndefined();
  expect(getMessageText(imported.localMessages.value[0])).toBe(
    "<scenario>Literal</scenario> {{WORLD}}\r\n<user> {{CHAR}}"
  );
});

it.each(["file", "clipboard"])(
  "keeps the entire draft intact while %s overwrite waits for confirmation or is cancelled",
  async (entry) => {
    const { profile, history } = structuralMessages();
    const before = { ...original()[0], groupId: "draft-group" };
    const target = createImporter(
      [profile, before, history],
      [PRESET_SOURCE_ANCHORS.TOOL]
    );
    const groups: PresetMessageGroup[] = [
      {
        id: "draft-group",
        name: "Draft",
        selectionMode: "checkbox",
        enabled: true,
      },
    ];
    const config = { "sample-module": { enabled: true } };
    target.presetGroups.value = groups;
    target.moduleConfig.value = config;
    const source = createImporter(
      [{ ...profile, isEnabled: true }, history],
      [PRESET_SOURCE_ANCHORS.WORLDBOOK]
    );
    source.moduleConfig.value = { "sample-module": { enabled: false } };
    await source.handleCopy();
    const exported = vi.mocked(writeText).mock.lastCall![0];
    const run = () => {
      if (entry === "file") return importFile(target, exported);
      vi.mocked(readText).mockResolvedValueOnce(exported);
      return target.handlePaste();
    };
    let cancel!: () => void;
    let confirmShown!: () => void;
    const shown = new Promise<void>((resolve) => {
      confirmShown = resolve;
    });
    confirmOverwrite.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          cancel = () => reject("cancel");
          confirmShown();
        })
    );
    const pending = run();
    await Promise.race([shown, pending]);
    expect(confirmOverwrite).toHaveBeenCalledTimes(1);
    const expectOriginalDraft = () => {
      expect(target.localMessages.value).toEqual([profile, before, history]);
      expect(target.presetGroups.value).toEqual(groups);
      expect(target.presetSources.value).toEqual([PRESET_SOURCE_ANCHORS.TOOL]);
      expect(target.moduleConfig.value).toEqual(config);
      expect(target.sync).not.toHaveBeenCalled();
    };
    expectOriginalDraft();
    cancel();
    await pending;
    expectOriginalDraft();
    expect(customMessage.error).not.toHaveBeenCalled();

    confirmOverwrite.mockResolvedValueOnce("confirm");
    await run();
    expect(target.localMessages.value).toEqual([
      { ...profile, isEnabled: true },
      history,
    ]);
    expect(target.presetSources.value).toEqual([
      PRESET_SOURCE_ANCHORS.WORLDBOOK,
    ]);
    expect(target.presetGroups.value).toEqual([]);
    expect(target.moduleConfig.value).toEqual(source.moduleConfig.value);
    expect(target.sync).toHaveBeenCalledTimes(1);
  }
);

it.each([1, 2, 3])(
  "retains target anchor settings when importing v%s data without them",
  async (version) => {
    const { profile, history } = structuralMessages();
    const messages = [original()[0]];
    const data =
      version === 1
        ? messages
        : {
            version,
            messages,
            ...(version === 3
              ? {
                  structuralPositions: [
                    { type: "chat_history", index: 2 },
                    { type: "user_profile", index: 0 },
                  ],
                }
              : {}),
          };
    const target = createImporter([profile, history]);
    confirmOverwrite.mockResolvedValueOnce("confirm");
    await importFile(target, JSON.stringify(data));
    expect(target.localMessages.value).toEqual(
      version === 3
        ? [profile, messages[0], history]
        : [profile, history, messages[0]]
    );
  }
);

// Protect native round trips, including inactive bodies; format-specific macro conversion stays at its parser.
it.each(["json", "yaml"] as const)(
  "preserves every body through native %s export and file import",
  async (format) => {
    const source = createImporter(original());
    await source.handleCopy(format);
    const exported = vi.mocked(writeText).mock.lastCall![0];
    const target = createImporter();
    await importFile(target, exported);
    expect(target.localMessages.value).toEqual(original());
    expect(target.sync).toHaveBeenCalledTimes(1);
  }
);

it("preserves native bodies through clipboard import", async () => {
  const source = createImporter(original());
  await source.handleCopy();
  vi.mocked(readText).mockResolvedValue(vi.mocked(writeText).mock.lastCall![0]);
  const target = createImporter();
  await target.handlePaste();
  expect(target.localMessages.value).toEqual(original());
});

it("round-trips a source after history and remembers an explicitly deleted source", async () => {
  const anchor = (id: string, type: string, content: string) => ({
    ...original()[0],
    id,
    type,
    content: textMessageParts(content),
    isEnabled: true,
  });
  const history = anchor("history", "chat_history", "");
  const profile = anchor("profile", "user_profile", "current user's template");
  const worldbook = {
    ...anchor(
      "worldbook",
      PRESET_SOURCE_ANCHORS.WORLDBOOK,
      "Heading\n{{worldbook_entries}}"
    ),
    toolCondition: "text" as const,
    isEnabled: false,
  };
  const messages = [profile, original()[0], history, worldbook];
  const source = createImporter(messages, [PRESET_SOURCE_ANCHORS.TOOL]);
  await source.handleCopy("json");
  const target = createImporter([history, profile]);
  confirmOverwrite.mockResolvedValueOnce("confirm");
  await importFile(target, vi.mocked(writeText).mock.lastCall![0]);
  expect(target.localMessages.value).toEqual(messages);
  expect(target.presetSources.value).toEqual([
    PRESET_SOURCE_ANCHORS.TOOL,
    PRESET_SOURCE_ANCHORS.WORLDBOOK,
  ]);
});

it("still converts Tavern macros at the prompt-file parser boundary", async () => {
  const target = createImporter();
  await importFile(
    target,
    JSON.stringify({
      prompts: [
        { identifier: "main", role: "system", content: "{{CHAR}} <user>" },
      ],
      prompt_order: [
        { character_id: 1, order: [{ identifier: "main", enabled: true }] },
      ],
    })
  );
  expect(target.showSTImportDialog.value).toBe(true);
  target.handleConfirmSTImport(target.stImportData.value);
  expect(getMessageText(target.localMessages.value[0])).toBe(
    "{{char}} {{user}}"
  );
  expect(target.sync).toHaveBeenCalledTimes(1);
});

it("round-trips unavailable sources, deleted source ownership and module configuration", async () => {
  const message = {
    ...original()[0],
    type: "future-module:memory",
    isEnabled: false,
    content: textMessageParts("prefix {{future_memory}}"),
  };
  const source = createImporter([message], ["future-module:deleted"]);
  source.moduleConfig.value = {
    "future-module": { enabled: false, raw: ["keep"] },
  };
  await source.handleCopy("json");
  const target = createImporter();
  await importFile(target, vi.mocked(writeText).mock.lastCall![0]);
  expect(target.localMessages.value).toEqual([message]);
  expect(target.presetSources.value).toEqual([
    "future-module:deleted",
    "future-module:memory",
  ]);
  expect(target.moduleConfig.value).toEqual(source.moduleConfig.value);
});
