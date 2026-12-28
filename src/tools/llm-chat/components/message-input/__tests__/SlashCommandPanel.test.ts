// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import InputPanelHost from "@/components/common/input-panel/InputPanelHost.vue";
import {
  getSlashCommands,
  getSystemCommands,
} from "../../../services/slashCommandService";
import type { SlashCommandItem } from "../../../types/slash-command";
import SlashCommandPanel from "../SlashCommandPanel.vue";

vi.mock("../../../services/slashCommandService", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/slashCommandService")
  >()),
  getSlashCommands: vi.fn(),
}));

const shortcut = {
  id: "quick-action:writing:review",
  name: "润色",
  displayName: "润色",
  description: "编辑草稿",
  category: "writing",
  categoryLabel: "日常写作",
  autoSend: true,
  type: "action",
} satisfies SlashCommandItem;

afterEach(() => vi.restoreAllMocks());

describe("slash command panel", () => {
  it("focuses search, supports grouped keyboard selection and leaves IME confirmation to the search field", async () => {
    vi.mocked(getSlashCommands).mockResolvedValue([
      ...getSystemCommands(),
      shortcut,
    ]);
    const scrollIntoView = vi.fn();
    const select = vi.fn();
    const wrapper = mount(InputPanelHost, {
      attachTo: document.body,
      props: {
        panel: {
          id: "slash-commands",
          title: "斜杠命令",
          component: SlashCommandPanel,
        },
        contentId: "panel",
        collapsed: false,
      },
      slots: {
        default: () =>
          h(SlashCommandPanel, { disabled: false, selectCommand: select }),
      },
    });

    try {
      await flushPromises();
      const search = wrapper.get<HTMLInputElement>('[role="combobox"]');
      expect(document.activeElement).toBe(search.element);
      await search.setValue("/日常写作");
      expect(wrapper.findAll('[role="option"]')).toHaveLength(1);
      await search.trigger("compositionstart");
      await search.trigger("keydown", { key: "Enter" });
      await search.trigger("keydown", { key: "Escape" });
      expect(select).not.toHaveBeenCalled();
      expect(wrapper.emitted("close")).toBeUndefined();
      await search.trigger("compositionend");
      await search.trigger("keydown", { key: "Enter" });
      expect(select).toHaveBeenCalledWith(shortcut);

      await search.setValue("系统操作");
      for (const option of wrapper.findAll<HTMLElement>('[role="option"]')) {
        option.element.scrollIntoView = scrollIntoView;
      }
      await search.trigger("keydown", { key: "ArrowDown" });
      await search.trigger("keydown", { key: "Enter" });
      expect(select).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "system:translate" })
      );
      expect(scrollIntoView).toHaveBeenCalledOnce();

      await search.setValue("模型");
      await search.trigger("keydown", { key: "Enter" });
      expect(select).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "system:model" })
      );

      await search.setValue("zzzzzz");
      await search.trigger("keydown", { key: "Enter" });
      expect(select).toHaveBeenCalledTimes(3);
      expect(wrapper.findAll('[role="option"]')).toHaveLength(0);
    } finally {
      wrapper.unmount();
    }
  });
});
