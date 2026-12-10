import {
  getMessageText,
  textMessageParts,
} from "../../../../shared/chat/content";
import { afterEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { readText, writeText } from "@/platform/native/clipboard";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import { usePresetImportExport } from "./usePresetImportExport";
import {
  PRESET_SOURCE_ANCHORS,
  type PresetSourceAnchor,
} from "@/shared/chat/anchors";

vi.mock("@/tools/llm-chat/composables/ui/useAnchorRegistry", () => ({
  useAnchorRegistry: () => ({ hasAnchor: () => false }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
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
  const sync = vi.fn();
  const moduleConfig = ref<
    import("@/shared/agents/module-contributions").AgentModuleConfig
  >({});
  const api = usePresetImportExport({
    localMessages,
    presetGroups: ref<PresetMessageGroup[]>([]),
    presetSources,
    moduleConfig,
    agentName: ref("Agent"),
    importFileInput: ref<HTMLInputElement | null>(null),
    onSyncToParent: sync,
  });
  return { ...api, localMessages, presetSources, moduleConfig, sync };
}
async function importFile(
  api: ReturnType<typeof createImporter>,
  text: string
) {
  await api.handleFileSelected({
    target: { files: [{ text: async () => text }], value: "preset.json" },
  } as unknown as Event);
}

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
