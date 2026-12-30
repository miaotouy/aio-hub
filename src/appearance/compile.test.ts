// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type {
  AppearanceBook,
  AppearanceProfile,
} from "@/shared/chat/appearance";
import {
  agentBook,
  compileAppearance,
  resolveLayer,
  editablePlacement,
} from "./compile";
const presets: AppearanceProfile[] = ["a", "b"].map((id) => ({
  id,
  name: id,
  css: `.${id}{}`,
  layers: [
    {
      id: "art",
      name: "art",
      slot: "area.background",
      width: "clamp(120px, 30%, 400px)",
      variants: {
        thinking: { source: "book" },
        dark: { opacity: 45 },
        narrow: { width: "50%" },
      },
    },
  ],
  options: [
    {
      id: "size",
      label: "Size",
      type: "range",
      min: 1,
      max: 10,
      unit: "px",
      default: 5,
    },
  ],
}));
function setup() {
  const library = { activeId: "a", profiles: [] };
  const book: AppearanceBook = {
    activeId: "daily",
    commonCss: ".all{}",
    profiles: [
      {
        id: "daily",
        name: "日常",
        base: "follow",
        css: ".daily{}",
        byPreset: {
          a: {
            values: { size: 8 },
            layers: {
              art: {
                slot: "pane.background",
                dx: -20,
                variants: { thinking: { opacity: 80 }, narrow: { dx: 0 } },
              },
            },
          },
        },
        layers: [{ id: "art", name: "立绘", slot: "pane.start.bottom" }],
      },
    ],
  };
  return {
    library,
    book,
    compile: () => compileAppearance(library, presets, book),
  };
}
const wide = {
  width: 900,
  dark: false,
  activity: "idle",
  detached: false,
} as const;
it("applies only the current preset's Markdown overrides and restores the base when paused", () => {
  const { library, book } = setup();
  const themes = presets.map((p) => ({
    ...p,
    markdownStyle: {
      blockquote: { color: "var(--primary-color)", borderRadius: "4px" },
    },
  }));
  const change = book.profiles[0].byPreset!.a;
  change.markdownStyle = { blockquote: { borderRadius: "18px" } };
  const resolve = () =>
    compileAppearance(library, themes, book).markdownVariables;
  expect(resolve()).toEqual({
    "--md-blockquote-color": "var(--primary-color)",
    "--md-blockquote-border-radius": "18px",
  });
  library.activeId = "b";
  expect(resolve()["--md-blockquote-border-radius"]).toBe("4px");
  library.activeId = "a";
  expect(resolve()["--md-blockquote-border-radius"]).toBe("18px");
  change.markdownStyle.globalEnabled = false;
  expect(resolve()["--md-blockquote-border-radius"]).toBe("4px");
});
it("resolves the frame independently of chat CSS and respects the desktop override", () => {
  const { library, book } = setup();
  const themes = [{ ...presets[0], shell: "snow" as const }, presets[1]];
  const role = book.profiles[0];
  const resolve = () => compileAppearance(library, themes, book);
  expect(resolve().shell).toBe("snow");
  library.activeId = "b";
  expect(resolve().shell).toBeUndefined();
  role.base = "a";
  expect(resolve().shell).toBe("snow");
  role.shell = "desktop";
  expect(resolve().shell).toBeUndefined();
  role.shell = "shore";
  expect(resolve().shell).toBe("shore");
  const off = compileAppearance(
    { ...library, allowShell: false },
    themes,
    book
  );
  expect(off.shell).toBeUndefined();
  expect(off.styles).toEqual(resolve().styles);
  book.disabled = true;
  expect(resolve().shell).toBeUndefined();
});
it("keeps layer and option overrides with their preset, including after switching back", () => {
  const { library, compile } = setup();
  const first = compile();
  expect(first.variables["--opt-size"]).toBe("8px");
  expect(first.styles).toEqual([".a{}", ".daily{}", ".all{}"]);
  expect(resolveLayer(first.layers[0], wide)).toMatchObject({
    dx: -20,
    slot: "pane.background",
  });
  expect(resolveLayer(first.layers[1], wide)).toMatchObject({
    dx: 0,
    slot: "pane.start.bottom",
  });
  library.activeId = "b";
  expect(compile().variables["--opt-size"]).toBe("5px");
  expect(resolveLayer(compile().layers[0], wide)).toMatchObject({
    dx: 0,
    slot: "area.background",
  });
  library.activeId = "a";
  expect(compile()).toEqual(first);
});
it("switches between fixed, independent and disabled agent styles without modifying the library", () => {
  const { book, library, compile } = setup();
  book.profiles[0].base = "b";
  expect(compile().base?.id).toBe("b");
  book.profiles[0].base = "none";
  expect(compile().styles).toEqual([".daily{}", ".all{}"]);
  book.disabled = true;
  expect(compile().styles).toEqual([".a{}"]);
  expect(library.activeId).toBe("a");
});
it("evaluates activity, theme and width independently per window while keeping the authored anchor", () => {
  const item = setup().compile().layers[0];
  const trace = {};
  const thinking = { ...wide, activity: "thinking" } as const;
  expect(resolveLayer(item, thinking)).toMatchObject({
    source: "book",
    opacity: 80,
    dx: -20,
  });
  expect(
    resolveLayer(item, { ...thinking, width: 400, dark: true }, trace)
  ).toMatchObject({ source: "book", opacity: 45, dx: 0, width: "50%" });
  expect(editablePlacement(item, "thinking")).toMatchObject({
    source: "book",
    opacity: 80,
    dx: -20,
  });
  expect(trace).toMatchObject({
    opacity: "dark",
    dx: "narrow",
    slot: "角色覆盖",
  });
  expect(resolveLayer(item, wide)).toMatchObject({
    source: "",
    opacity: 100,
    dx: -20,
    width: "clamp(120px, 30%, 400px)",
  });
});
it("combines simultaneous interaction variants in a fixed order for each viewport", () => {
  const { book, compile } = setup();
  const patch = book.profiles[0].byPreset!.a.layers!.art;
  Object.assign(patch.variants!, {
    readingHistory: { dx: 42 },
    inputFocused: { dy: 5 },
    hasDraft: { scale: 80 },
    hasAttachments: { opacity: 65 },
    dragging: { rotation: 8 },
    waitingApproval: { opacity: 30 },
  });
  const layer = compile().layers[0];
  const reading = {
    ...wide,
    activity: "thinking",
    width: 400,
    dark: true,
  } as const;
  const result = resolveLayer(layer, {
    ...reading,
    interactions: [
      "waitingApproval",
      "hasAttachments",
      "readingHistory",
      "dragging",
      "inputFocused",
      "hasDraft",
    ],
  });
  expect(result).toMatchObject({
    source: "book",
    width: "50%",
    dx: 42,
    dy: 5,
    scale: 80,
    opacity: 30,
    rotation: 8,
  });
  expect(
    resolveLayer(layer, { ...wide, interactions: ["hasAttachments"] })
  ).toMatchObject({
    dx: -20,
    dy: 0,
    scale: 100,
    opacity: 65,
    rotation: 0,
  });
  expect(resolveLayer(layer, reading)).toMatchObject({ dx: 0, opacity: 45 });
});
it("reads an old sidebar composition once and respects a later deliberate removal", () => {
  const legacy = {
    images: { idle: JSON.stringify(["", "book"]) },
    order: "top",
    height: 55,
    align: "center",
    vertical: "bottom",
    scale: 90,
    x: 2,
    y: -5,
    opacity: 96,
    fade: 8,
  } as const;
  const agent = {
    assets: [
      { id: "book", type: "image" as const, filename: "b.png", path: "b.png" },
    ],
  };
  const book = agentBook(agent, legacy);
  expect(book.profiles[0].layers).toMatchObject([
    {
      slot: "pane.start.top",
      extent: 55,
      source: "agent-asset://self/default/book",
      insetX: "2%",
      insetY: "-5%",
    },
  ]);
  book.profiles[0].layers = [];
  expect(
    agentBook({ ...agent, chatAppearance: book }, legacy).profiles[0].layers
  ).toEqual([]);
});

it("falls back to the global style when an imported profile lost its layer list", () => {
  const damaged = {
    activeId: "broken",
    profiles: [{ id: "broken", name: "Broken" }],
    commonCss: ".damaged{}",
  } as AppearanceBook;
  const book = agentBook({ chatAppearance: damaged });
  expect(
    compileAppearance({ activeId: "a", profiles: [] }, presets, book).styles
  ).toEqual([".a{}"]);
});

it("applies folded artwork last only on the persistent module rail", () => {
  const { compile } = setup();
  const item = compile().layers[0];
  item.patch = {
    slot: "shell.rail.bottom",
    variants: {
      narrow: { source: "portrait", opacity: 60 },
      railCollapsed: { source: "owl" },
    },
  };
  const icons = { ...wide, width: 64, railCollapsed: true };
  expect(resolveLayer(item, { ...wide, width: 220 }).source).toBe("portrait");
  expect(resolveLayer(item, icons)).toMatchObject({
    source: "owl",
    opacity: 60,
  });
  expect(editablePlacement(item, "railCollapsed").opacity).toBe(100);
  item.patch.slot = "input.top";
  expect(resolveLayer(item, icons).source).toBe("portrait");
});

it("inherits the chosen wallpaper as a unit and keeps a role's desktop choice independent of shell tint", () => {
  const { library, book } = setup();
  const image = { source: "/wallpapers/owl.webp", opacity: 35 };
  const themes = [{ ...presets[0], wallpaper: image }, presets[1]];
  const role = book.profiles[0];
  const resolve = () =>
    compileAppearance({ ...library, allowShell: false }, themes, book);
  expect(resolve().wallpaper).toEqual(image);
  role.wallpaper = { source: "global" };
  expect(resolve().wallpaper).toEqual({ source: "global" });
  role.wallpaper = { source: "agent-asset://portrait" };
  expect(resolve().wallpaper).toEqual(role.wallpaper);
  book.disabled = true;
  expect(resolve().wallpaper).toEqual(image);
  library.activeId = "b";
  expect(resolve().wallpaper.source).toBe("global");
});
