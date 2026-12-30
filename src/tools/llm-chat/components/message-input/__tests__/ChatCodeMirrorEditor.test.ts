// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { EditorView } from "@codemirror/view";
import {
  cursorCharRight,
  deleteCharBackward,
  redo,
  undo,
} from "@codemirror/commands";
import { editorFills } from "@/services/agent-control/editor-fill";
import ChatCodeMirrorEditor from "../ChatCodeMirrorEditor.vue";
import ChatTextareaEditor from "../ChatTextareaEditor.vue";
import type { SessionMentions } from "@/shared/chat/session-mentions";

vi.mock("@/composables/useTheme", () => ({
  useTheme: () => ({ isDark: ref(false) }),
}));
vi.mock("../../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => ({ updateLastCursorPosition: vi.fn() }),
}));
vi.mock("../../../macro-engine", () => ({
  MacroRegistry: {
    getInstance: () => ({ getAllMacros: () => [{ name: "test" }] }),
  },
  initializeMacroEngine: vi.fn(),
}));
vi.mock("../../../services/slashCommandService", () => ({
  getSlashCommands: vi.fn().mockResolvedValue([]),
  filterCommands: vi.fn().mockReturnValue([]),
  applyCommand: vi.fn(),
}));
vi.mock("../../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref(null) }),
}));
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({
    currentSessionId: "session",
    getSessionIndexById: (id: string) => ({ id, name: "营地" }),
  }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn() }),
}));

let wrapper: ReturnType<typeof mount<typeof ChatCodeMirrorEditor>>;
afterEach(() => wrapper?.unmount());

describe("chat editor text insertion", () => {
  it.each(["CodeMirror", "textarea"])(
    "%s inserts a dropped mention after the selection and restores its binding on redo",
    async (kind) => {
      const props = { value: "甲乙丙", sessionMentions: {} };
      const editor =
        kind === "CodeMirror"
          ? mount(ChatCodeMirrorEditor, { props })
          : mount(ChatTextareaEditor, { props });
      try {
        editor.vm.setSelectionRange(1, 2);
        editor.vm.insertSessionMention("camp");
        await nextTick();
        const draft = () =>
          editor.emitted<[string, SessionMentions]>("update-draft")!.at(-1)!;
        const [text, bindings] = draft();
        const [key] = Object.keys(bindings);
        expect(bindings).toEqual({
          [key]: { sessionId: "camp", label: "营地" },
        });
        expect(text).toBe(`甲乙【@营地·${key}】丙`);
        const caret = text.length - 1;
        expect(editor.vm.getSelectionRange()).toEqual({
          start: caret,
          end: caret,
        });

        const input = editor.get(
          kind === "CodeMirror" ? ".cm-content" : "textarea"
        );
        await input.trigger("keydown", { key: "z", ctrlKey: true });
        expect(draft()).toEqual([props.value, {}]);
        await input.trigger("keydown", { key: "y", ctrlKey: true });
        expect(draft()).toEqual([text, bindings]);
      } finally {
        editor.unmount();
      }
    }
  );

  it("fills an empty chat as one edit without submitting or replacing a draft", async () => {
    wrapper = mount(ChatCodeMirrorEditor, {
      props: { value: "", disabled: true },
    });
    const el = wrapper.get(".cm-content").element as HTMLElement;
    const fill = editorFills.get(el)!;
    expect(fill("ignored")).toBe("readonly");
    await wrapper.setProps({ disabled: false });
    expect(fill("first\nsecond")).toBe("filled");
    expect(fill("overwrite")).toBe("busy");
    expect(wrapper.emitted("update:value")).toEqual([["first\nsecond"]]);
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(undo(EditorView.findFromDOM(el)!)).toBe(true);
    expect(wrapper.vm.getValue()).toBe("");
  });
  it.each(["", "天气"])(
    "undoes a resolved sticker in place of '%s' in one step",
    (original) => {
      const pending = "【file::uploading:preview】";
      const image = "【file::image】";
      const value = `今天${original}真好`;
      wrapper = mount(ChatCodeMirrorEditor, {
        props: {
          value: "",
          placeholderImages: new Map([
            [
              "preview",
              {
                name: "图片",
                src: "preview.png",
                status: "pending" as const,
                selectedText: original,
              },
            ],
          ]),
        },
      });
      const editor = wrapper.vm;
      const view = EditorView.findFromDOM(
        wrapper.get(".cm-editor").element as HTMLElement
      )!;
      editor.insertText(value);
      const end = 2 + original.length;
      editor.setSelectionRange(2, end);
      editor.insertText(pending, end, end, true);
      expect(wrapper.findAll(".cm-chat-image-placeholder")).toHaveLength(1);
      editor.replaceRange(
        image,
        2,
        end + pending.length,
        false,
        original.length
      );
      expect(editor.getValue()).toBe(`今天${image}真好`);
      expect(editor.getSelectionRange().start).toBe(2 + image.length);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe(value);
      expect(redo(view)).toBe(true);
      expect(editor.getValue()).toBe(`今天${image}真好`);
      expect(undo(view)).toBe(true);
      expect(undo(view)).toBe(true);
      expect(editor.getValue()).toBe("");
    }
  );

  it("moves across an image and removes only the occurrence before the caret", () => {
    const marker = "【file::test-image】";
    const body = `甲${marker}，乙${marker}。 \u0060${marker}\u0060 [链接](${marker}) <i title="${marker}">字</i> file://${marker}`;
    wrapper = mount(ChatCodeMirrorEditor, {
      props: {
        value: body,
        placeholderImages: new Map([
          ["test-image", { name: "表情", src: "image.png" }],
        ]),
      },
    });
    const editor = wrapper.vm;
    const view = EditorView.findFromDOM(
      wrapper.get(".cm-editor").element as HTMLElement
    )!;
    expect(wrapper.findAll(".cm-chat-image-placeholder")).toHaveLength(2);
    expect(editor.getValue()).toBe(body);
    editor.setSelectionRange(1, 1);
    expect(cursorCharRight(view)).toBe(true);
    expect(editor.getSelectionRange()).toEqual({
      start: 1 + marker.length,
      end: 1 + marker.length,
    });
    expect(deleteCharBackward(view)).toBe(true);
    expect(editor.getValue()).toBe(body.replace(marker, ""));
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(body);
  });

  it("keeps the displayed draft while disabled, then allows editing again", async () => {
    wrapper = mount(ChatCodeMirrorEditor, { props: { value: "draft" } });
    const editor = wrapper.vm;
    const view = EditorView.findFromDOM(
      wrapper.get(".cm-editor").element as HTMLElement
    )!;
    editor.insertText(" before save", 5);
    await wrapper.setProps({ disabled: true });
    expect(undo(view)).toBe(false);
    expect(editor.getValue()).toBe("draft before save");

    await wrapper.setProps({ disabled: false });
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe("draft");
  });

  // Protects attachment restoration: imported line endings must preserve content,
  // place the caret after the inserted text, and remain undoable in the real editor.
  it.each([
    { value: "", from: 0, to: 0, text: "第一行\r\n第二行\r\n" },
    {
      value: "前缀选区后缀内容足够长",
      from: 2,
      to: 4,
      text: "甲\r\n\r\n乙\n😀\r丙",
    },
  ])("inserts multiline text into '$value'", ({ value, from, to, text }) => {
    wrapper = mount(ChatCodeMirrorEditor, { props: { value } });
    const editor = wrapper.vm;
    const view = EditorView.findFromDOM(
      wrapper.get(".cm-editor").element as HTMLElement
    )!;
    editor.setSelectionRange(from, to);
    const normalized = text.replace(/\r\n?/g, "\n");
    const expected = value.slice(0, from) + normalized + value.slice(to);
    const caret = from + normalized.length;

    editor.insertText(text, from, to);

    expect(editor.getValue()).toBe(expected);
    expect(editor.getSelectionRange()).toEqual({ start: caret, end: caret });
    expect(wrapper.emitted("update:value")?.slice(-1)[0]).toEqual([expected]);
    expect(undo(view)).toBe(true);
    expect(editor.getValue()).toBe(value);
    expect(editor.getSelectionRange()).toEqual({ start: from, end: to });
    expect(redo(view)).toBe(true);
    expect(editor.getValue()).toBe(expected);
  });
});
