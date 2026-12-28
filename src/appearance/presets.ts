// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { AppearanceProfile } from "@/shared/chat/appearance";
import chatRadio from "@/config/css-presets/chat-radio.css?raw";
import chatShore from "@/config/css-presets/chat-shore.css?raw";
import chatSnow from "@/config/css-presets/chat-snow.css?raw";
import mountains from "./assets/snow-mountains.svg?url";
import snowbank from "./assets/snowbank.svg?url";
import snowman from "./assets/snowman.svg?url";
import snowOwl from "./assets/snow-owl.svg?url";
import snowHat from "./assets/snow-hat.svg?url";

export const snowOwlRef = "preset://chat-snow/snow-owl.svg";
const snowmanRef = "preset://chat-snow/snowman.svg";
const snowHatRef = "preset://chat-snow/snow-hat.svg";

export const builtinImages: Record<string, { label: string; url: string }> = {
  "preset://chat-snow/snow-mountains.svg": {
    label: "雪山与松林",
    url: mountains,
  },
  "preset://chat-snow/snowbank.svg": { label: "积雪", url: snowbank },
  [snowOwlRef]: { label: "雪鸮", url: snowOwl },
  [snowmanRef]: { label: "雪人", url: snowman },
  [snowHatRef]: { label: "雪帽", url: snowHat },
};

export const builtinProfiles: AppearanceProfile[] = [
  {
    id: "chat-shore",
    name: "海岸手记",
    shell: "shore",
    layers: [],
    css: chatShore,
  },
  {
    id: "chat-radio",
    name: "夜航电台",
    shell: "radio",
    wallpaper: { source: "solid" },
    layers: [],
    css: chatRadio,
  },
  {
    id: "chat-snow",
    name: "初雪来信",
    shell: "snow",
    wallpaper: { source: "snow" },
    css: chatSnow,
    options: [
      {
        id: "snow-depth",
        label: "积雪厚度",
        type: "range",
        default: 16,
        min: 0,
        max: 32,
        unit: "px",
      },
      {
        id: "snowfall",
        label: "雪点强度",
        type: "range",
        default: 55,
        min: 0,
        max: 100,
        unit: "%",
      },
      {
        id: "moonlight",
        wallpaper: "snow",
        label: "月光亮度",
        type: "range",
        default: 85,
        min: 0,
        max: 100,
        unit: "%",
      },
    ],
    layers: [
      {
        id: "snow-owl",
        name: "雪鸮",
        source: snowOwlRef,
        slot: "shell.rail.bottom",
        align: "center",
        vertical: "bottom",
        extent: 60,
        width: "94px",
        height: "100%",
        variants: {
          railCollapsed: {
            extent: 90,
            width: "52px",
            height: "90%",
            insetY: "-5%",
          },
        },
      },
      {
        id: "snowman",
        name: "雪人",
        source: snowmanRef,
        slot: "input.top",
        variants: { detached: { visible: false } },
        align: "right",
        vertical: "top",
        width: "48px",
        height: "42px",
        insetX: "-6%",
        insetY: "calc(-42px - var(--opt-snow-depth, 16px) / 2)",
      },
      {
        id: "snow-hat",
        name: "雪帽",
        source: snowHatRef,
        slot: "input.top",
        variants: { detached: { visible: false } },
        align: "right",
        vertical: "top",
        width: "48px",
        height: "19px",
        insetX: "-6%",
        insetY: "calc(-51px - var(--opt-snow-depth, 16px) / 2)",
      },
    ],
  },
];
