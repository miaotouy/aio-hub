<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import {
  ref,
  watch,
  onMounted,
  onBeforeUnmount,
  shallowRef,
  nextTick,
  h,
  render,
} from "vue";
import {
  EditorView,
  keymap,
  tooltips,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import {
  EditorState,
  Compartment,
  Prec,
  StateEffect,
  Transaction,
} from "@codemirror/state";
import { editorFills } from "@/services/agent-control/editor-fill";
import { useTheme } from "@/composables/useTheme";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import { markdown } from "@codemirror/lang-markdown";
import { vscodeLight, vscodeDark } from "@uiw/codemirror-theme-vscode";
import {
  autocompletion,
  acceptCompletion,
  closeCompletion,
  completionStatus,
  selectedCompletion,
  CompletionContext,
  CompletionResult,
  Completion,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  invertedEffects,
  isolateHistory,
  insertNewline,
} from "@codemirror/commands";
import {
  highlightSelectionMatches,
  searchKeymap,
  search,
} from "@codemirror/search";
import {
  MacroRegistry,
  initializeMacroEngine,
  type MacroDefinition,
} from "../../macro-engine";
import {
  getSlashCommands,
  filterCommands,
  applyCommand,
} from "../../services/slashCommandService";
import type { ChatInputContext } from "../../types/slash-command";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { createModuleLogger } from "@/utils/logger";
import {
  imagePlaceholderWidgets,
  type PlaceholderImage,
} from "./imagePlaceholderWidgets";
import { presentSlashCommand } from "./slashCommandPresentation";
import {
  mentionRanges,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import {
  sameMentionBindings,
  sessionMentionQuery,
  useSessionMentionEditor,
  type MentionAnchor,
  type MentionEditorProps,
} from "./sessionMentionEditor";
import {
  createMentionIcon,
  sessionMentionWidgets,
} from "./sessionMentionWidgets";

const externalChange = StateEffect.define<{
  undo: () => void;
  redo: () => void;
  direction: "record" | "undo" | "redo";
}>();

const logger = createModuleLogger("ChatCodeMirrorEditor");

interface Props extends MentionEditorProps {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  height?: string | number;
  maxHeight?: string | number;
  sendKey?: "ctrl+enter" | "enter";
  isDetached?: boolean;
  placeholderImages?: ReadonlyMap<string, PlaceholderImage>;
}

const props = withDefaults(defineProps<Props>(), {
  value: "",
  placeholder: "输入消息...",
  disabled: false,
  height: "auto",
  maxHeight: "70vh",
  sendKey: "ctrl+enter",
  isDetached: false,
});

const emit = defineEmits<{
  (e: "update:value", val: string): void;
  (e: "submit"): void;
  (e: "keydown", event: KeyboardEvent): void;
  (e: "paste", event: ClipboardEvent): void;
  (e: "mention-menu", visible: boolean): void;
  (e: "update-draft", text: string, mentions: SessionMentions): void;
  (e: "preview-mention", anchor: MentionAnchor): void;
  (e: "leave-mention"): void;
}>();

const editorContainer = ref<HTMLElement>();
const view = shallowRef<EditorView>();
let isDestroyed = false;
const inputManager = useChatInputManager();
const mentions = useSessionMentionEditor();

// 标记是否正在执行从外部 props 到内部 doc 的同步
// 用于防止“回音”效应：外部修改 -> watch 触发 -> dispatch -> updateListener 触发 -> emit -> 覆盖外部修改
let isSyncingFromProps = false;
let isComposing = false;
let pendingPropsValueDuringComposition: string | null = null;
let lastEmittedValue = props.value;

const editableConf = new Compartment();
const editability = (disabled: boolean) => [
  EditorView.editable.of(!disabled),
  EditorState.readOnly.of(disabled),
];
const themeConf = new Compartment();
const imageWidgets = imagePlaceholderWidgets(
  props.placeholderImages ?? new Map()
);
const mentionWidgets = sessionMentionWidgets(
  () => props.sessionMentions ?? {},
  () => props.invalidSessionMentions,
  (anchor) => emit("preview-mention", anchor),
  () => emit("leave-mention")
);
const placeholderConf = new Compartment();
const { isDark } = useTheme();

// CodeMirror 搜索面板汉化
const zhCnPhrases: Record<string, string> = {
  Find: "查找",
  find: "查找",
  Replace: "替换",
  replace: "替换",
  next: "下一个",
  Next: "下一个",
  previous: "上一个",
  Previous: "上一个",
  all: "全部",
  All: "全部",
  "match case": "区分大小写",
  "Match case": "区分大小写",
  "by word": "全字匹配",
  "By word": "全字匹配",
  regexp: "正则表达式",
  Regexp: "正则表达式",
  "regular expression": "正则表达式",
  "Regular expression": "正则表达式",
  "replace all": "全部替换",
  "Replace all": "全部替换",
  "replace with": "替换为",
  "Replace with": "替换为",
  close: "关闭",
  Close: "关闭",
  "next match": "下一个匹配",
  "Next match": "下一个匹配",
  "previous match": "上一个匹配",
  "Previous match": "上一个匹配",
};

// 宏补全源
const macroCompletionSource = (
  context: CompletionContext
): CompletionResult | null => {
  // 获取当前行光标前的文本
  const line = context.state.doc.lineAt(context.pos);
  const textBefore = line.text.slice(0, context.pos - line.from);

  // 匹配以 {{ 开头的宏前缀，支持字母、数字、下划线和冒号
  const match = textBefore.match(/\{\{([a-zA-Z0-9_:]*)$/);
  if (!match) return null;

  const prefix = match[1].toLowerCase();
  const startPos = context.pos - match[1].length;

  const registry = MacroRegistry.getInstance();
  const macros = registry.getAllMacros();

  const options: Completion[] = (macros as MacroDefinition[])
    .filter((m) => m.supported !== false)
    .filter(
      (m) =>
        m.name.toLowerCase().includes(prefix) ||
        m.description.toLowerCase().includes(prefix)
    )
    .map((m) => ({
      label: m.name,
      type: "variable",
      detail: m.description,
      info: m.example ? `示例: ${m.example}` : undefined,
      apply: (
        view: EditorView,
        completion: Completion,
        from: number,
        to: number
      ) => {
        // 插入完整的宏格式 {{name}}，注意此时 from 是前缀开始的位置
        // 我们需要把前面的 {{ 也替换掉
        const wordStart = from - 2; // 减去 {{ 的长度
        const insertText = `{{${completion.label}}}`;
        view.dispatch({
          changes: { from: wordStart, to: to, insert: insertText },
          selection: { anchor: wordStart + insertText.length },
        });
      },
    }));

  if (options.length === 0) return null;

  return {
    from: startPos,
    options,
    filter: false, // 我们已经手动过滤过了
  };
};

/** 基于当前视图构建斜杠命令执行上下文 */
function buildSlashCommandContext(editView: EditorView): ChatInputContext {
  const { currentAgentId } = useLlmChatUiState();
  const chatStore = useLlmChatStore();
  return {
    getValue: () => editView.state.doc.toString(),
    replaceValue: (text: string) => {
      editView.dispatch({
        changes: { from: 0, to: editView.state.doc.length, insert: text },
      });
    },
    insertText: (text: string, from?: number, to?: number) => {
      const start = from ?? editView.state.selection.main.from;
      const end = to ?? editView.state.selection.main.to;
      const insert = editView.state.toText(text);
      editView.dispatch({
        changes: { from: start, to: end, insert },
        selection: { anchor: start + insert.length },
      });
    },
    requestSubmit: () => emit("submit"),
    focus: () => editView.focus(),
    isDetached: props.isDetached,
    agentId: currentAgentId.value || undefined,
    sessionId: chatStore.currentSessionId || undefined,
  };
}

/** 斜杠命令补全源：输入 / 唤起（行首或空白后），与 {{宏补全}} 并列生效 */
const slashCommandCompletionSource = async (
  context: CompletionContext
): Promise<CompletionResult | null> => {
  if (props.disabled || isComposing) return null;
  const line = context.state.doc.lineAt(context.pos);
  const textBefore = line.text.slice(0, context.pos - line.from);

  // / 必须位于行首或空白字符之后，避免误触发路径、URL 中的斜杠
  const match = textBefore.match(/(^|\s)\/([^\s/]*)$/);
  if (!match) return null;

  const prefix = match[2].toLowerCase();
  // match[1] 长度 + "/" 字符
  const slashStart = context.pos - match[2].length - 1;

  const { currentAgentId } = useLlmChatUiState();
  const commands = await getSlashCommands({
    agentId: currentAgentId.value || undefined,
  });
  const filtered = filterCommands(commands, prefix);
  if (filtered.length === 0) return null;

  const options: SlashCompletion[] = filtered.map((item) => {
    const presentation = presentSlashCommand(item);
    return {
      label: `/${item.name}`,
      displayLabel: presentation.title,
      detail: presentation.description,
      type: "slash-command",
      presentation,
      apply: (applyView, _completion, from, to) => {
        applyView.dispatch({
          changes: { from, to, insert: "" },
          selection: { anchor: from },
        });
        void applyCommand(item, buildSlashCommandContext(applyView)).catch(
          (error) => logger.warn("斜杠命令执行失败", error)
        );
      },
    };
  });

  return {
    from: slashStart,
    options,
    filter: false,
  };
};

interface SlashCompletion extends Completion {
  presentation: ReturnType<typeof presentSlashCommand>;
}

function getSlashPresentation(completion: Completion) {
  return completion.type === "slash-command"
    ? (completion as SlashCompletion).presentation
    : undefined;
}

function mentionBindings(editor: EditorView) {
  return editor.state.field(mentionWidgets.field).bindings;
}

function insertSessionMention(
  editor: EditorView,
  sessionId: string,
  from = editor.state.selection.main.to,
  to = from
) {
  if (
    props.disabled ||
    props.sessionMentionAvailability ||
    isComposing ||
    editor.composing
  )
    return;
  const result = mentions.insert(
    editor.state.doc.toString(),
    mentionBindings(editor),
    sessionId
  );
  if (!result) return;
  editor.dispatch({
    changes: { from, to, insert: result.marker },
    effects: mentionWidgets.setBindings.of(result.bindings),
    selection: { anchor: from + result.marker.length },
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  editor.focus();
}

function mentionCompletionSource(
  context: CompletionContext
): CompletionResult | null {
  if (!props.sessionMentions || props.disabled || isComposing || context.view?.composing)
    return null;
  const text = context.state.doc.toString();
  const trigger = sessionMentionQuery(text, context.pos);
  if (!trigger) return null;
  const reason = props.sessionMentionAvailability;
  if (reason)
    return {
      from: trigger.from,
      filter: false,
      options: [
        {
          label: "提及会话",
          detail: reason,
          type: "session-mention",
          apply: () => {},
        },
      ],
    };
  const options: Completion[] = mentions
    .candidates(
      text,
      context.state.field(mentionWidgets.field).bindings,
      trigger.query
    )
    .map(({ id, title, detail }) => ({
      label: title,
      detail,
      type: "session-mention",
      apply: (editor, _option, from, to) =>
        insertSessionMention(editor, id, from, to),
    }));
  return options.length ? { from: trigger.from, options, filter: false } : null;
}

// 基础样式扩展
const baseTheme = EditorView.theme({
  "&": {
    height: "auto",
    minHeight: "40px",
    fontSize: "14px",
    backgroundColor: "transparent !important",
    fontFamily: "var(--el-font-family)",
  },
  "&.cm-editor": {
    fontFamily: "var(--el-font-family)",
  },
  ".cm-scroller": {
    fontFamily: "var(--el-font-family)",
    overflow: "auto",
    backgroundColor: "transparent !important",
  },
  ".cm-content": {
    padding: "10px 14px",
    fontFamily: "var(--el-font-family)",
    lineHeight: "1.6",
    color: "var(--text-color)",
    caretColor: "var(--text-color)", // 确保原生光标颜色也跟随文字
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--text-color)",
  },
  ".cm-placeholder": {
    color: "var(--text-color-light)",
    fontStyle: "normal",
    fontFamily: "var(--el-font-family)",
  },
  "&.cm-focused": {
    outline: "none",
  },
  // 隐藏 gutter
  ".cm-gutters": {
    display: "none",
  },
  // 补全弹窗样式适配
  ".cm-tooltip-autocomplete": {
    backgroundColor: "var(--container-bg)",
    border: "1px solid var(--border-color)",
    borderRadius: "8px",
    boxShadow: "var(--el-box-shadow-light)",
    backdropFilter: "blur(var(--ui-blur))",
  },
  ".cm-completionLabel": {
    color: "var(--text-color)",
  },
  ".cm-completionMatched": {
    color: "var(--primary-color)",
    textDecoration: "none",
    fontWeight: "bold",
  },
  ".cm-completionDetail": {
    color: "var(--text-color-secondary)",
    fontSize: "12px",
    marginLeft: "8px",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--el-fill-color-light)",
    color: "var(--primary-color)",
  },
});

const syncDocFromProps = (newVal: string, bindings = props.sessionMentions) => {
  if (!view.value) return;
  if (isComposing) return; // composition 期间绝不回写

  const currentDoc = view.value.state.doc.toString();
  if (newVal === currentDoc && bindings === undefined) return;

  logger.debug("外部值变化，执行 dispatch 同步", {
    newValLength: newVal.length,
    currentDocLength: currentDoc.length,
  });
  isSyncingFromProps = true;
  try {
    view.value.dispatch({
      changes:
        newVal === currentDoc
          ? undefined
          : { from: 0, to: currentDoc.length, insert: newVal },
      effects:
        bindings === undefined
          ? undefined
          : mentionWidgets.setBindings.of(bindings),
    });
    lastEmittedValue = newVal;
  } finally {
    // 使用 nextTick 确保在当前事件循环结束后再重置，
    // 因为 dispatch 可能会同步触发 updateListener
    nextTick(() => {
      isSyncingFromProps = false;
    });
  }
};

function emitDraft(editor: EditorView, text: string) {
  if (props.sessionMentions !== undefined) {
    emit("update-draft", text, mentionBindings(editor));
  } else {
    emit("update:value", text);
  }
}

function buildState() {
  return EditorState.create({
    doc: props.value,
    extensions: [
      EditorState.phrases.of(zhCnPhrases),
      Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              emit("submit");
              return true;
            },
          },
          {
            key: "Enter",
            run: (editView) => {
              if (isComposing || editView.composing) return false;
              if (completionStatus(editView.state)) {
                if (
                  props.sessionMentionAvailability &&
                  selectedCompletion(editView.state)?.type === "session-mention"
                )
                  closeCompletion(editView);
                else {
                  acceptCompletion(editView);
                  return true;
                }
              }
              if (props.sendKey === "enter") {
                emit("submit");
                return true;
              }
              return false; // 继续交给 defaultKeymap 处理换行
            },
            shift: insertNewline,
          },
        ])
      ),
      history(),
      invertedEffects.of((transaction) =>
        transaction.effects
          .filter((effect) => effect.is(externalChange))
          .map((effect) =>
            externalChange.of({
              ...effect.value,
              direction: effect.value.direction === "undo" ? "redo" : "undo",
            })
          )
      ),
      editableConf.of(editability(props.disabled)),
      themeConf.of(isDark.value ? vscodeDark : vscodeLight),
      highlightSelectionMatches(),
      search({ top: true }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      markdown(),
      imageWidgets.extensions,
      mentionWidgets.extensions,
      autocompletion({
        override: [
          macroCompletionSource,
          slashCommandCompletionSource,
          mentionCompletionSource,
        ],
        icons: false,
        addToOptions: [
          {
            position: 20,
            render(completion) {
              if (completion.type === "session-mention") {
                const icon = document.createElement("span");
                icon.className = "cm-slash-command-icon";
                icon.append(createMentionIcon());
                return icon;
              }
              const entry = getSlashPresentation(completion);
              if (!entry) return null;
              const icon = document.createElement("span");
              icon.className = "cm-slash-command-icon";
              render(h(entry.icon, { size: 16, "aria-hidden": "true" }), icon);
              return icon;
            },
          },
          {
            position: 60,
            render(completion) {
              const entry = getSlashPresentation(completion);
              if (!entry) return null;
              const metadata = [entry.group, entry.delivery].filter(Boolean);
              if (!metadata.length) return null;
              const detail = document.createElement("span");
              detail.className = "cm-slash-command-meta";
              detail.textContent = metadata.join(" · ");
              return detail;
            },
          },
        ],
      }),
      tooltips({
        parent: document.body,
      }),
      placeholderConf.of(cmPlaceholder(props.placeholder || "")),
      baseTheme,
      EditorView.lineWrapping,
      EditorView.updateListener.of((update) => {
        if (props.isDetached) {
          const visible = selectedCompletion(update.state)?.type === "session-mention";
          if (visible !== (selectedCompletion(update.startState)?.type === "session-mention"))
            emit("mention-menu", visible);
        }
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(externalChange)) {
              if (effect.value.direction === "undo") effect.value.undo();
              if (effect.value.direction === "redo") effect.value.redo();
            }
          }
        }
        // 监听文档变化
        const mentionChanged = update.transactions.some((transaction) =>
          transaction.effects.some((effect) =>
            effect.is(mentionWidgets.setBindings)
          )
        );
        if (update.docChanged || mentionChanged) {
          if (isSyncingFromProps || isComposing) {
            logger.debug(
              "正在从 props 同步或 IME 组合中，忽略本次 docChanged emit"
            );
            return;
          }
          const newDoc = update.state.doc.toString();
          lastEmittedValue = newDoc;
          logger.debug("updateListener docChanged, emit update:value", {
            docLength: newDoc.length,
            hasUploading: newDoc.includes("uploading:"),
          });
          emitDraft(update.view, newDoc);
        }

        // 监听光标/选择变化，同步到全局 manager
        if (update.selectionSet || update.docChanged) {
          const { from } = update.state.selection.main;
          inputManager.updateLastCursorPosition(from);
        }
      }),
      // 监听原始键盘事件
      EditorView.domEventHandlers({
        mousedown: (event) => {
          // 点击编辑器内部任何空白区域（如 cm-editor/cm-scroller），确保光标能正确进入 cm-content
          const target = event.target as HTMLElement | null;
          if (target && !target.closest(".cm-content") && view.value) {
            view.value.focus();
          }
          return false;
        },
        compositionstart: () => {
          isComposing = true;
          pendingPropsValueDuringComposition = null;
          return false;
        },
        compositionend: () => {
          isComposing = false;
          const pendingValue = pendingPropsValueDuringComposition;
          pendingPropsValueDuringComposition = null;

          // compositionend 后 CM6 可能还需要一个 tick 来完成 DOM → doc 同步
          // 必须在此补 emit，否则 composition 期间被拦截的输入会"丢失"
          nextTick(() => {
            if (!view.value) return;
            const currentDoc = view.value.state.doc.toString();

            // 补 emit：如果最终文档和上次 emit 的不同，同步出去
            if (currentDoc !== lastEmittedValue) {
              lastEmittedValue = currentDoc;
              emitDraft(view.value, currentDoc);
            }

            // 如果 composition 期间有 pending 的外部值，且用户没改动，补应用
            if (pendingValue !== null && currentDoc === lastEmittedValue) {
              if (props.value === pendingValue && pendingValue !== currentDoc) {
                syncDocFromProps(pendingValue);
              }
            }
          });
          return false;
        },
        keydown: (event) => {
          // 阻止搜索快捷键冒泡到外层 chat 搜索
          if (
            (event.ctrlKey || event.metaKey) &&
            (event.key === "f" || event.key === "h")
          ) {
            event.stopPropagation();
          }
          emit("keydown", event);
          return false;
        },
        paste: (event) => {
          emit("paste", event);
          return event.defaultPrevented;
        },
      }),
    ],
  });
}

onMounted(() => {
  isDestroyed = false;
  if (!editorContainer.value) return;
  if (MacroRegistry.getInstance().getAllMacros().length === 0)
    initializeMacroEngine();

  const editor = new EditorView({
    state: buildState(),
    parent: editorContainer.value,
  });
  view.value = editor;
  editorFills.set(editor.contentDOM, (text) => {
    if (
      isDestroyed ||
      props.disabled ||
      editor.state.readOnly ||
      !editor.state.facet(EditorView.editable)
    )
      return "readonly";
    if (
      isComposing ||
      editor.composing ||
      props.value ||
      editor.state.doc.length ||
      isSyncingFromProps
    )
      return "busy";
    editor.dispatch(editor.state.replaceSelection(text), {
      userEvent: "input.paste",
    });
    return "filled";
  });
});

onBeforeUnmount(() => {
  if (props.isDetached) emit("mention-menu", false);
  isDestroyed = true;
  if (view.value) editorFills.delete(view.value.contentDOM);
  view.value?.destroy();
  view.value = undefined;
});

// 监听外部值变化
watch(
  () =>
    [props.value, props.sessionMentions, props.sessionMentionScope] as const,
  ([newVal, bindings, scope], [_oldVal, oldBindings, oldScope]) => {
    if (!view.value || isDestroyed) return;
    if (scope !== oldScope) {
      isComposing = false;
      pendingPropsValueDuringComposition = null;
      lastEmittedValue = newVal;
      view.value.setState(buildState());
      view.value.dispatch({
        effects: imageWidgets.setImages.of(
          props.placeholderImages ?? new Map()
        ),
      });
      return;
    }
    if (newVal === lastEmittedValue && bindings === oldBindings) return;
    if (
      newVal === view.value.state.doc.toString() &&
      bindings !== undefined &&
      sameMentionBindings(bindings, mentionBindings(view.value))
    )
      return;

    if (isComposing) {
      pendingPropsValueDuringComposition = newVal;
      logger.debug("IME 组合输入中，延后外部值同步", {
        newValLength: newVal.length,
      });
      return;
    }

    syncDocFromProps(newVal, bindings);
  }
);
watch(
  () => props.invalidSessionMentions,
  (invalid) =>
    view.value?.dispatch({ effects: mentionWidgets.setInvalid.of(invalid) })
);

// 监听禁用状态
watch(
  () => props.placeholderImages,
  (images) =>
    view.value?.dispatch({
      effects: imageWidgets.setImages.of(images ?? new Map()),
    })
);

watch(
  () => props.disabled,
  (disabled) => {
    if (view.value && !isDestroyed) {
      view.value.dispatch({
        effects: editableConf.reconfigure(editability(disabled)),
      });
    }
  }
);

// 监听主题变化
watch(isDark, (dark) => {
  if (view.value && !isDestroyed) {
    view.value.dispatch({
      effects: themeConf.reconfigure(dark ? vscodeDark : vscodeLight),
    });
  }
});

// 监听 placeholder 变化
watch(
  () => props.placeholder,
  (placeholder) => {
    if (view.value && !isDestroyed) {
      view.value.dispatch({
        effects: placeholderConf.reconfigure(cmPlaceholder(placeholder || "")),
      });
    }
  }
);

// 暴露方法给父组件
defineExpose({
  insertSessionMention: (sessionId: string) => {
    if (view.value) insertSessionMention(view.value, sessionId);
  },
  removeSessionMention: (key: string) => {
    const editor = view.value;
    if (!editor || props.disabled) return;
    const changes = mentionRanges(
      editor.state.doc.toString(),
      mentionBindings(editor)
    )
      .filter((range) => range.key === key)
      .map(({ from, to }) => ({ from, to, insert: "" }));
    if (!changes.length) return;
    editor.dispatch({ changes, annotations: isolateHistory.of("full") });
    editor.focus();
  },
  setSessionMentionBranch: (key: string, leafId?: string) => {
    const editor = view.value;
    if (!editor || props.disabled) return;
    const bindings = mentionBindings(editor);
    const current = bindings[key];
    if (!current) return;
    editor.dispatch({
      effects: mentionWidgets.setBindings.of({
        ...bindings,
        [key]: { ...current, pinnedLeafId: leafId, leafId: undefined },
      }),
      annotations: isolateHistory.of("full"),
    });
  },
  getSlashCommandContext: () =>
    view.value && buildSlashCommandContext(view.value),
  recordExternalChange: (undo: () => void, redo: () => void) => {
    view.value?.dispatch({
      effects: externalChange.of({ undo, redo, direction: "record" }),
      annotations: isolateHistory.of("full"),
    });
  },
  focus: () => view.value?.focus(),
  // 模拟 textarea 的 setSelectionRange
  setSelectionRange: (start: number, end: number) => {
    view.value?.dispatch({
      selection: { anchor: start, head: end },
      scrollIntoView: true,
    });
  },
  getSelectionRange: () => {
    if (!view.value) return { start: 0, end: 0 };
    const { from, to } = view.value.state.selection.main;
    return { start: from, end: to };
  },
  insertText: (text: string, from?: number, to?: number, pending?: boolean) => {
    if (!view.value) return;
    const docLength = view.value.state.doc.length;
    const range = view.value.state.selection.main;

    // 越界检查与修正
    let insertFrom = from ?? range.from;
    let insertTo = to ?? range.to;

    if (insertFrom < 0) insertFrom = 0;
    if (insertFrom > docLength) insertFrom = docLength;
    if (insertTo < insertFrom) insertTo = insertFrom;
    if (insertTo > docLength) insertTo = docLength;

    // 按编辑器归一化换行后的长度定位光标，避免 CRLF 文本导致选区越界。
    const insert = view.value.state.toText(text);

    view.value.dispatch({
      changes: { from: insertFrom, to: insertTo, insert },
      selection: { anchor: insertFrom + insert.length },
      annotations:
        pending === undefined
          ? undefined
          : pending
            ? Transaction.addToHistory.of(false)
            : isolateHistory.of("full"),
      scrollIntoView: true,
    });

    // 立即同步到外部，防止竞态
    const newDoc = view.value.state.doc.toString();
    emitDraft(view.value, newDoc);
  },
  /**
   * 静默替换文本：只做文本替换，不移动光标位置。
   * CodeMirror 会自动 map 光标（如果光标在替换区域之后会正确偏移）。
   * 用于上传完成后占位符 ID 替换等不应打断用户输入的场景。
   */
  replaceRange: (
    text: string,
    from: number,
    to: number,
    recordHistory = true,
    selectedLength?: number
  ) => {
    if (!view.value) return;
    const docLength = view.value.state.doc.length;

    // 越界检查与修正
    let replaceFrom = from;
    let replaceTo = to;

    if (replaceFrom < 0) replaceFrom = 0;
    if (replaceFrom > docLength) replaceFrom = docLength;
    if (replaceTo < replaceFrom) replaceTo = replaceFrom;
    if (replaceTo > docLength) replaceTo = docLength;

    const changes = { from: replaceFrom, to: replaceTo, insert: text };
    if (selectedLength !== undefined) {
      // 先移除临时预览，再将选区替换为图片。两步一起显示，只有后者进入历史。
      const { state } = view.value;
      const restore = state.update({
        changes: { from: replaceFrom + selectedLength, to: replaceTo },
        selection:
          state.selection.main.empty && state.selection.main.head === replaceTo
            ? { anchor: replaceFrom, head: replaceFrom + selectedLength }
            : undefined,
        annotations: Transaction.addToHistory.of(false),
      });
      const commit = restore.state.update({
        changes: { ...changes, to: replaceFrom + selectedLength },
        selection: state.selection.map(state.changes(changes)),
        annotations: isolateHistory.of("full"),
      });
      view.value.update([restore, commit]);
    } else {
      view.value.dispatch({
        changes,
        annotations: Transaction.addToHistory.of(recordHistory),
      });
    }

    // 立即同步到外部，防止竞态
    const newDoc = view.value.state.doc.toString();
    emitDraft(view.value, newDoc);
  },
  getValue: () => {
    return view.value?.state.doc.toString() || "";
  },
});

// 容器点击事件：点击 .chat-cm-editor 边缘或留白时，委托聚焦给内部 view
const handleContainerMouseDown = (e: MouseEvent) => {
  const target = e.target as HTMLElement | null;
  if (!target?.closest(".cm-content") && view.value) {
    view.value.focus();
  }
};
</script>

<template>
  <div
    ref="editorContainer"
    class="chat-cm-editor"
    data-testid="chat-message-editor"
    :class="{ disabled }"
    :style="{
      height: typeof height === 'number' ? height + 'px' : height,
      maxHeight: typeof maxHeight === 'number' ? maxHeight + 'px' : maxHeight,
    }"
    @mousedown="handleContainerMouseDown"
  ></div>
</template>

<style>
.cm-chat-image-placeholder {
  position: relative;
  display: inline-flex;
  vertical-align: middle;
  min-width: 18px;
  margin-inline: 2px;
  border-radius: 4px;
  overflow: hidden;
}

.cm-chat-image-placeholder img {
  display: block;
  height: 24px;
  max-width: 36px;
  object-fit: contain;
}

.cm-chat-image-indicator {
  position: absolute;
  inset: auto 0 0;
  text-align: center;
  line-height: 1;
  background: var(--card-bg);
  color: var(--text-color);
}

.cm-chat-image-placeholder[data-status="error"] .cm-chat-image-indicator {
  color: var(--error-color);
}

.cm-chat-image-tooltip {
  display: grid;
  gap: 4px;
  max-width: 200px;
  padding: 6px;
  color: var(--text-color);
  background: var(--container-bg);
  overflow-wrap: anywhere;
}

.cm-chat-image-tooltip img {
  max-width: 100%;
  max-height: 180px;
  object-fit: contain;
}

/* 全局样式，用于处理挂载到 body 的补全弹窗 */
.cm-tooltip.cm-tooltip-autocomplete {
  background-color: var(--container-bg) !important;
  border: 1px solid var(--border-color) !important;
  border-radius: 8px !important;
  box-shadow: var(--el-box-shadow-light) !important;
  backdrop-filter: blur(var(--ui-blur)) !important;
  overflow: hidden !important;
}

.cm-tooltip-autocomplete ul {
  font-family: inherit !important;
}

.cm-tooltip-autocomplete ul li {
  padding: 4px 8px !important;
}

.cm-tooltip-autocomplete ul li[aria-selected] {
  background-color: var(--el-fill-color-light) !important;
  color: var(--primary-color) !important;
}

.cm-completionLabel {
  color: var(--text-color) !important;
}

.cm-completionMatched {
  color: var(--primary-color) !important;
  text-decoration: none !important;
  font-weight: bold !important;
}

.cm-completionDetail {
  color: var(--text-color-secondary) !important;
  font-size: 12px !important;
  margin-left: 8px !important;
}

.cm-tooltip.cm-tooltip-autocomplete > ul:has(.cm-slash-command-icon) {
  max-height: min(288px, 42vh);
  max-width: min(680px, 90vw);
}
.cm-tooltip-autocomplete li:has(.cm-slash-command-icon) {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  min-height: 32px;
}
.cm-slash-command-icon ~ .cm-completionDetail {
  font-style: normal !important;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cm-tooltip-autocomplete li > .cm-slash-command-icon {
  display: inline-flex;
  margin-right: 8px;
  vertical-align: middle;
  color: var(--text-color-secondary);
}

.cm-tooltip-autocomplete li[aria-selected] > .cm-slash-command-icon {
  color: var(--primary-color);
}

.cm-slash-command-icon ~ .cm-completionLabel {
  font-weight: 500;
}

.cm-slash-command-meta {
  margin-left: 8px;
  color: var(--primary-color);
  font-size: 12px;
}
</style>

<style scoped>
.chat-cm-editor {
  width: 100%;
  min-height: 40px;
  cursor: text;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.chat-cm-editor.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

:deep(.cm-editor) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

:deep(.cm-scroller) {
  overflow: auto !important;
}

/* 搜索面板适配 */
:deep(.cm-panels) {
  border-top: var(--border-width) solid var(--border-color);
  background-color: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  z-index: 10;
}

:deep(.cm-panel.cm-search) {
  padding: 6px 10px;
  color: var(--text-color);
  background: transparent;
  border: none;
}

:deep(.cm-panel input.cm-textfield) {
  background-color: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  color: var(--text-color);
  border-radius: 4px;
  padding: 2px 6px;
  outline: none;
  box-shadow: none;
  appearance: none;
  transition: border-color 0.2s;
}

:deep(.cm-panel input.cm-textfield:focus) {
  border-color: var(--primary-color);
}

:deep(.cm-panel label) {
  font-size: 12px;
  color: var(--text-color-light);
  cursor: pointer;
}

:deep(.cm-panel button.cm-button) {
  background-color: var(--card-bg);
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  padding: 2px 8px;
  border-radius: 4px;
  cursor: pointer;
  background-image: none;
  box-shadow: none;
  transition: all 0.2s;
}

:deep(.cm-panel button.cm-button:hover) {
  background-color: var(--el-fill-color-light);
  border-color: var(--primary-color);
}

:deep(.cm-panel [name="close"]) {
  color: var(--text-color-light);
  cursor: pointer;
  border-radius: 4px;
  border: none;
  background: transparent;
  box-shadow: none;
  background-image: none;
  transition: all 0.2s;
}

:deep(.cm-panel [name="close"]:hover) {
  background-color: color-mix(in srgb, var(--error-color) 15%, transparent);
  color: var(--error-color);
}
</style>
