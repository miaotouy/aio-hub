// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { computed, nextTick } from "vue";
import type {
  PreviewArtifact,
  PreviewEnvironment,
} from "@/shared/chat/preview-artifacts";
import { RendererVersion } from "@/shared/rich-text/types";
import { DEFAULT_SETTINGS } from "@/shared/chat/default-settings";
import { Tokenizer } from "@/tools/rich-text-renderer/parser/Tokenizer";
import type { TokenizerOptions } from "@/tools/rich-text-renderer/parser/types";
import { buildRichTextRendererSettings } from "../../../utils/richTextRendererSettings";
import ChatVisualPreview from "../ChatVisualPreview.vue";

vi.mock("@/tools/rich-text-renderer/parser/tokenizerService", () => ({
  tokenizerService: {
    release() {},
    complete: async (text: string, options: TokenizerOptions) =>
      new Tokenizer(options).tokenize(text),
    tokenize: async (text: string, options: TokenizerOptions) =>
      new Tokenizer(options).tokenize(text),
  },
}));
vi.mock("@/composables/useIframeTheme", () => ({
  useIframeTheme: (content: () => string) => ({
    themedContent: computed(content),
  }),
}));
vi.mock("@/tools/token-calculator/worker/calculator.proxy", () => ({
  calculatorProxy: { calculate: vi.fn() },
}));
const environment: PreviewEnvironment = {
  width: 640,
  dark: true,
  fontFamily: "sans-serif",
  fontSize: 16,
  lineHeight: 1.5,
  letterSpacing: 0,
  renderer: buildRichTextRendererSettings(DEFAULT_SETTINGS.uiPreferences, {
    screenshotMode: true,
  }),
};
let wrapper: ReturnType<typeof mount>;
function start(
  artifact: PreviewArtifact,
  version = environment.renderer.version
) {
  wrapper = mount(ChatVisualPreview, {
    attachTo: document.body,
    props: {
      width: 390,
      environment: {
        ...environment,
        renderer: { ...environment.renderer, version },
      },
      artifact,
    },
  });
  Object.defineProperty(wrapper.element, "scrollHeight", { value: 231 });
  return wrapper;
}
afterEach(() => {
  wrapper?.unmount();
  vi.restoreAllMocks();
});

it("waits for the actual document, not iframe load or a different frame, and reports script warnings", async () => {
  const view = start({
    path: "card.html",
    mode: "interactive",
    source: "<!doctype html><html><head></head><body>card</body></html>",
  });
  const iframe = view.get("iframe");
  await iframe.trigger("load");
  const send = (
    data: object,
    source: Window | null = (iframe.element as HTMLIFrameElement).contentWindow
  ) => window.dispatchEvent(new MessageEvent("message", { source, data }));
  send({ type: "artifact-paintable" }, window);
  await nextTick();
  expect(view.emitted("paintable")).toBeUndefined();
  send({ type: "artifact-paintable" });
  await vi.waitFor(() => expect(view.emitted("paintable")).toHaveLength(1));
  expect(view.emitted("ready")).toBeUndefined();
  send({ type: "iframe-log", level: "error", args: ["missing chart"] });
  send({ type: "artifact-ready" });
  await vi.waitFor(() =>
    expect(view.emitted("ready")).toEqual([
      [{ height: 231, warnings: [expect.stringContaining("missing chart")] }],
    ])
  );
});

it("paints message content first and waits for decoding, keeping a failed image as a warning", async () => {
  let reject!: () => void;
  const decode = vi.fn(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      })
  );
  const original = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "decode"
  );
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    value: decode,
    configurable: true,
  });
  const view = start({
    path: "card.md",
    mode: "message",
    source: '<div>map<img src="data:," alt="bridge"></div>',
  });
  try {
    await vi.waitFor(() => expect(decode).toHaveBeenCalled());
  } finally {
    if (original)
      Object.defineProperty(HTMLImageElement.prototype, "decode", original);
    else Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  }
  expect(view.emitted("paintable")).toHaveLength(1);
  expect(view.emitted("ready")).toBeUndefined();
  reject();
  await vi.waitFor(() =>
    expect(view.emitted("ready")).toEqual([
      [{ height: 231, warnings: [expect.stringContaining("bridge")] }],
    ])
  );
});

it.each([
  RendererVersion.V1_MARKDOWN_IT,
  RendererVersion.V2_CUSTOM_PARSER,
  RendererVersion.PURE_MARKDOWN_IT,
])("confines embedded documents to interactive mode (%s)", async (version) => {
  const view = start(
    {
      path: "card.html",
      mode: "message",
      source: '<div>map<iframe srcdoc="child"></iframe></div>',
    },
    version
  );
  await vi.waitFor(() => expect(view.text()).toContain("map"));
  expect(view.find("iframe").exists()).toBe(false);
});
