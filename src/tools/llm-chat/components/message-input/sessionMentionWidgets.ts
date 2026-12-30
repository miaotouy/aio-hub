// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { invertedEffects } from "@codemirror/commands";
import {
  activeSessionMentions,
  mentionRanges,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import type { MentionAnchor } from "./sessionMentionEditor";

type MentionRange = ReturnType<typeof mentionRanges>[number];

export const sessionMentionIcon = "M3 4h18v13H8l-5 4V4Zm4 5h10M7 12h7";

export function createMentionIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "14");
  icon.setAttribute("height", "14");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "1.6");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  const outline = document.createElementNS(ns, "path");
  outline.setAttribute("d", sessionMentionIcon);
  icon.append(outline);
  return icon;
}

class MentionWidget extends WidgetType {
  constructor(
    readonly range: MentionRange,
    readonly invalid: boolean,
    readonly open: (anchor: MentionAnchor) => void,
    readonly leave: () => void
  ) {
    super();
  }
  eq(other: MentionWidget) {
    return (
      this.range.key === other.range.key &&
      this.range.label === other.range.label &&
      this.invalid === other.invalid
    );
  }
  toDOM() {
    const anchor = document.createElement("button");
    anchor.type = "button";
    anchor.className = "chat-session-mention-chip";
    anchor.toggleAttribute("data-invalid", this.invalid);
    anchor.setAttribute("aria-label", `会话引用：${this.range.label}`);
    anchor.setAttribute("aria-haspopup", "dialog");
    const label = document.createElement("span");
    label.textContent = this.range.label;
    anchor.append(createMentionIcon(), label);
    anchor.addEventListener("pointerenter", () =>
      this.open({ key: this.range.key, anchor, interactive: false })
    );
    anchor.addEventListener("pointerleave", this.leave);
    anchor.addEventListener("mousedown", (event) => event.preventDefault());
    anchor.addEventListener("click", () =>
      this.open({ key: this.range.key, anchor, interactive: true })
    );
    return anchor;
  }
}

export function sessionMentionWidgets(
  initial: () => SessionMentions,
  initialInvalid: () => ReadonlySet<string> | undefined,
  open: (anchor: MentionAnchor) => void,
  leave: () => void
) {
  const setBindings = StateEffect.define<SessionMentions>();
  const setInvalid = StateEffect.define<ReadonlySet<string> | undefined>();
  function build(
    text: string,
    previous: SessionMentions,
    invalid: ReadonlySet<string> | undefined
  ) {
    const bindings = activeSessionMentions(text, previous);
    const decorations = Decoration.set(
      mentionRanges(text, bindings).map((range) =>
        Decoration.replace({
          widget: new MentionWidget(
            range,
            !!invalid?.has(range.key),
            open,
            leave
          ),
        }).range(range.from, range.to)
      )
    );
    return { bindings, invalid, decorations };
  }

  const field = StateField.define<{
    bindings: SessionMentions;
    invalid?: ReadonlySet<string>;
    decorations: DecorationSet;
  }>({
    create: (state) => build(state.doc.toString(), initial(), initialInvalid()),
    update(value, transaction) {
      const bindings = transaction.effects
        .slice()
        .reverse()
        .find((effect) => effect.is(setBindings));
      const invalid = transaction.effects.find((effect) =>
        effect.is(setInvalid)
      );
      return transaction.docChanged || bindings || invalid
        ? build(
            transaction.newDoc.toString(),
            bindings?.value ?? value.bindings,
            invalid ? invalid.value : value.invalid
          )
        : value;
    },
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
    ],
  });
  const undo = invertedEffects.of((transaction) => {
    if (
      !transaction.docChanged &&
      !transaction.effects.some((effect) => effect.is(setBindings))
    )
      return [];
    const before = transaction.startState.field(field).bindings;
    const next = transaction.effects
      .slice()
      .reverse()
      .find((effect) => effect.is(setBindings));
    const after = activeSessionMentions(
      transaction.newDoc.toString(),
      next?.value ?? before
    );
    if (
      Object.keys(before).length === Object.keys(after).length &&
      Object.keys(before).every((key) => before[key] === after[key])
    )
      return [];
    return [setBindings.of(before)];
  });
  return { field, setBindings, setInvalid, extensions: [field, undo] };
}
