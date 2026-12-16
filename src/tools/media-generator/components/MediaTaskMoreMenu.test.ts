// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOMWrapper,
  flushPromises,
  mount,
  type VueWrapper,
} from "@vue/test-utils";
import ElementPlus from "element-plus";
import type { Asset } from "@/types/asset-management";
import type { MediaTask } from "../types";
import MediaTaskMoreMenu from "./MediaTaskMoreMenu.vue";

const mocks = vi.hoisted(() => ({
  addAssets: vi.fn(),
  addContentToInput: vi.fn(),
  push: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/tools/llm-chat/services/llmChatService", () => ({
  llmChatService: mocks,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: mocks.warning },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));

const asset = (id: string) =>
  ({ id, path: `${id}.png`, type: "image" }) as Asset;
const first = asset("first");
const second = asset("second");
const reference = asset("reference");
let wrapper: VueWrapper | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.addAssets.mockImplementation((assets: Asset[]) => assets.length);
  mocks.addContentToInput.mockReturnValue({ success: true });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  document.body.innerHTML = "";
});

async function openMenu() {
  wrapper = mount(MediaTaskMoreMenu, {
    attachTo: document.body,
    props: {
      task: {
        id: "task",
        type: "image",
        status: "completed",
        input: {
          prompt: "生成提示词",
          modelId: "model",
          profileId: "profile",
          params: { inputAttachments: [reference, reference] },
        },
        resultAsset: first,
        resultAssets: [first, second],
        progress: 100,
        createdAt: 0,
      } satisfies MediaTask,
    },
    global: { plugins: [ElementPlus] },
  });
  await wrapper.get('button[aria-label="更多操作"]').trigger("click");
  await vi.waitFor(() => expect(actions().length).toBeGreaterThan(0));
  return wrapper;
}

function actions() {
  return new DOMWrapper(document.body).findAll('[role="menuitem"]');
}

describe("media task actions", () => {
  it("adds all task results and the selected prompt to the Chat draft", async () => {
    await openMenu();
    await actions()[0].trigger("click");
    await flushPromises();
    expect(mocks.addAssets).toHaveBeenCalledWith([first, second]);
    expect(mocks.addContentToInput).toHaveBeenCalledWith("生成提示词");
    expect(mocks.push).toHaveBeenCalledWith("/llm-chat");
  });

  it("honors attachment options and deduplicates reference materials", async () => {
    await openMenu();
    const options = new DOMWrapper(document.body).findAll(
      'input[type="checkbox"]'
    );
    await options[0].setValue(false);
    await options[1].setValue(true);
    await actions()[0].trigger("click");
    await flushPromises();
    expect(mocks.addAssets).toHaveBeenCalledWith([first, second, reference]);
    expect(mocks.addContentToInput).not.toHaveBeenCalled();
  });

  it("keeps file actions connected and reports partial Chat attachment delivery", async () => {
    const menu = await openMenu();
    await actions()[1].trigger("click");
    await menu.get('button[aria-label="更多操作"]').trigger("click");
    await actions()[2].trigger("click");
    expect(menu.emitted("download")).toHaveLength(1);
    expect(menu.emitted("open-directory")).toHaveLength(1);
    mocks.addAssets.mockReturnValue(1);
    await menu.get('button[aria-label="更多操作"]').trigger("click");
    await actions()[0].trigger("click");
    await flushPromises();
    expect(mocks.warning).toHaveBeenCalledOnce();
  });
});
