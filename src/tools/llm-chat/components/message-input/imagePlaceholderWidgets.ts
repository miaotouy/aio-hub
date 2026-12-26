// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  hoverTooltip,
  type DecorationSet,
} from "@codemirror/view";
import { imagePlaceholderRanges } from "./imagePlaceholderRanges";

export interface PlaceholderImage {
  name: string;
  src: string;
  previewSrc?: string;
  status?: "pending" | "error";
  selectedText?: string;
}

type Images = ReadonlyMap<string, PlaceholderImage>;

function createImageElement({ name, src }: PlaceholderImage) {
  const img = document.createElement("img");
  img.alt = name;
  img.src = src;
  img.draggable = false;
  return img;
}

class ImageWidget extends WidgetType {
  constructor(readonly image: PlaceholderImage) {
    super();
  }
  eq(other: ImageWidget) {
    return (
      this.image.src === other.image.src &&
      this.image.name === other.image.name &&
      this.image.previewSrc === other.image.previewSrc &&
      this.image.status === other.image.status
    );
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-chat-image-placeholder";
    if (this.image.status) element.dataset.status = this.image.status;
    if (this.image.src) element.append(createImageElement(this.image));
    const status =
      this.image.status === "pending"
        ? "正在导入"
        : this.image.status === "error"
          ? "导入失败"
          : "";
    element.setAttribute(
      "aria-label",
      [this.image.name, status].filter(Boolean).join(" · ")
    );
    if (status) {
      const indicator = document.createElement("span");
      indicator.className = "cm-chat-image-indicator";
      indicator.textContent = this.image.status === "error" ? "!" : "…";
      element.append(indicator);
    }
    return element;
  }
  ignoreEvent() {
    return false;
  }
}

function decorations(text: string, images: Images) {
  if (!images.size) return Decoration.none;
  return Decoration.set(
    imagePlaceholderRanges(text).flatMap(({ id, from, to }) => {
      const image = images.get(id);
      const selection = image?.selectedText;
      if (selection && text.endsWith(selection, from)) from -= selection.length;
      return image
        ? [
            Decoration.replace({ widget: new ImageWidget(image) }).range(
              from,
              to
            ),
          ]
        : [];
    }),
    true
  );
}

export function imagePlaceholderWidgets(initial: Images) {
  const setImages = StateEffect.define<Images>();
  const field = StateField.define<{
    images: Images;
    decorations: DecorationSet;
  }>({
    create: (state) => ({
      images: initial,
      decorations: decorations(state.doc.toString(), initial),
    }),
    update(value, transaction) {
      const images =
        transaction.effects.find((effect) => effect.is(setImages))?.value ??
        value.images;
      return transaction.docChanged || images !== value.images
        ? {
            images,
            decorations: decorations(transaction.newDoc.toString(), images),
          }
        : value;
    },
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
    ],
  });
  const tooltip = hoverTooltip((view, position, side) => {
    let match:
      { from: number; to: number; image: PlaceholderImage } | undefined;
    view.state
      .field(field)
      .decorations.between(position, position, (from, to, decoration) => {
        if ((position === from && side < 0) || (position === to && side > 0))
          return;
        const widget = decoration.spec.widget;
        if (widget instanceof ImageWidget)
          match = { from, to, image: widget.image };
      });
    if (!match) return null;
    const { from, to, image } = match;
    return {
      pos: from,
      end: to,
      above: true,
      create: () => {
        const dom = document.createElement("div");
        dom.className = "cm-chat-image-tooltip";
        if (image.src)
          dom.append(
            createImageElement({ ...image, src: image.previewSrc || image.src })
          );
        const label = document.createElement("span");
        label.textContent = image.name;
        dom.append(label);
        return { dom };
      },
    };
  });
  return { setImages, extensions: [field, tooltip] };
}
