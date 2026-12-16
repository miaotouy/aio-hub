// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ElementPlus, { ElMessageBox } from "element-plus";
import { createMemoryHistory, createRouter, routerKey } from "vue-router";
import type {
  ComfyApp,
  ComfyConnection,
  ComfyRun,
} from "@/shared/runtime/comfyui";
import ComfyConnectionDialog from "../ComfyConnectionDialog.vue";
import ComfyWorkspace from "../ComfyWorkspace.vue";
import { publishedApp } from "../comfyClient";
import {
  mediaReference,
  workflowImage,
} from "../../media-generator/composables/workflowImages";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn(),
  save: vi.fn(),
  writeTextFile: vi.fn(),
  invoke: vi.fn(),
  readWorkflow: vi.fn(),
}));
vi.mock("../readWorkflow", () => ({ readWorkflow: mocks.readWorkflow }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/platform/native/dialog", () => ({ save: mocks.save }));
vi.mock("@/platform/native/fs", () => ({ writeTextFile: mocks.writeTextFile }));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetById: async (id: string) => ({ id, type: "image" }),
    getAssetUrl: async ({ id }: { id: string }) => `${id}.png`,
  },
}));
vi.mock("../../media-generator/composables/useGalleryPreview", () => ({
  useGalleryPreview: () => ({}),
}));
vi.mock("../../media-generator/components/GalleryMarks.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/WallpaperAssetPicker.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/DropZone.vue", () => ({
  default: { name: "DropZone", template: "<div />" },
}));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: {
    props: ["modelValue", "title"],
    template: `<section v-if="modelValue" role="dialog" :aria-label="title"><slot /><slot name="footer" /></section>`,
  },
}));

function local(port: number, connectionId: string): ComfyConnection {
  const apiBaseUrl = `http://127.0.0.1:${port}`;
  return {
    connectionId,
    kind: "local",
    adapter: "native",
    name: `本机 ${port}`,
    port,
    apiBaseUrl,
    editorUrl: `${apiBaseUrl}/`,
  };
}
const first = local(8188, "a");
const second = local(8190, "b");
const remote: ComfyConnection = {
  connectionId: "gpu",
  kind: "remote",
  adapter: "native",
  name: "工作室",
  apiBaseUrl: "https://example.com/prefix/comfy",
  editorUrl: "https://example.com/editor/",
};
async function selectRemote() {
  wrapper.getComponent(ComfyConnectionDialog).vm.$emit("saved", remote);
  await flushPromises();
  await location().setValue(remote.connectionId);
}
const app: ComfyApp = {
  appId: "legacy-1",
  defaultConnectionId: "a",
  editorConnectionId: "a",
  history: { connectionId: "a", promptId: "original" },
  name: "去背景",
  inputs: [{ label: "提示词", kind: "text", initial: "initial" }],
};
const record: ComfyRun = {
  runId: "submitted",
  appId: app.appId,
  appName: app.name,
  created: 123456,
  target: first,
  promptId: "remote-task",
};
let router: ReturnType<typeof createRouter>;
let wrapper: VueWrapper;
const button = (name: string) => {
  const match = wrapper.findAll("button").find((b) => b.text() === name);
  if (!match) throw Error(`找不到操作：${name}`);
  return match;
};
async function click(name: string) {
  await button(name).trigger("click");
  await flushPromises();
}
const location = () =>
  wrapper.get<HTMLSelectElement>('select[aria-label="运行位置"]');
const input = (label: string) =>
  wrapper.get<HTMLInputElement>(`input[aria-label="${label}"]`);
const calls = (method: string) =>
  mocks.execute.mock.calls
    .filter(([, m]) => m === method)
    .map(([, , args]) => args);

beforeEach(async () => {
  vi.resetAllMocks();
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: {} }],
  });
  vi.spyOn(ElMessageBox, "confirm").mockResolvedValue(
    "confirm" as Awaited<ReturnType<typeof ElMessageBox.confirm>>
  );
  mocks.invoke.mockResolvedValue(undefined);
  mocks.query.mockImplementation(async (_tool, method) => {
    if (method === "connections") return [first, second];
    if (method === "library") return [{ ...app }];
    if (method === "runs") return [record];
    if (method === "recent")
      return [{ id: "original", name: app.name, count: 1, issue: "" }];
    throw Error(method);
  });
  mocks.execute.mockImplementation(async (_tool, method, args) => {
    if (method === "run" || method === "refetch") return [method];
    if (method === "setDefault")
      return { ...app, defaultConnectionId: args.connectionId };
    if (method === "removeConnection" || method === "remove") return true;
    if (method === "capture") return { ...app };
    throw Error(method);
  });
  wrapper = mount(ComfyWorkspace, {
    global: {
      plugins: [ElementPlus],
      provide: { [routerKey]: router },
      stubs: {
        ElSelect: {
          props: ["modelValue"],
          template: `<select :value="modelValue || ''" @change="$emit('update:modelValue', $event.target.value)"><option value="" /><slot /></select>`,
        },
        ElOption: { template: "<option><slot /></option>" },
        ElDropdown: { template: '<div><slot /><slot name="dropdown" /></div>' },
        ElDropdownMenu: { template: "<div><slot /></div>" },
        ElDropdownItem: { template: "<button><slot /></button>" },
      },
    },
  });
  await flushPromises();
});
afterEach(() => {
  wrapper.unmount();
  vi.restoreAllMocks();
});

describe("ComfyUI 运行位置", () => {
  it("关联画布后保留现有输入与临时运行位置，导出原应用的可编辑画布", async () => {
    await input("提示词").setValue("draft");
    await location().setValue("b");
    publishedApp.value = { ...app, hasWorkflow: true };
    await flushPromises();
    expect(input("提示词").element.value).toBe("draft");
    expect(location().element.value).toBe("b");
    mocks.save.mockResolvedValueOnce("draft.json");
    mocks.query.mockResolvedValueOnce('{"nodes":[{"id":1}]}');
    await click("导出画布");
    expect(mocks.query).toHaveBeenCalledWith("comfyui", "workflow", {
      appId: app.appId,
    });
    expect(mocks.writeTextFile).toHaveBeenCalledExactlyOnceWith(
      "draft.json",
      '{"nodes":[{"id":1}]}'
    );
  });

  it("本次选择只用一次，显式保存默认后沿用；两者都保留已填参数和编辑来源", async () => {
    await input("提示词").setValue("edited");
    await location().setValue("b");
    await click("运行应用");
    expect(location().element.value).toBe("a");
    expect(calls("setDefault")).toEqual([]);
    await click("运行应用");
    await location().setValue("b");
    await click("设为默认");
    expect(calls("setDefault")).toEqual([
      { appId: app.appId, connectionId: "b" },
    ]);
    await click("本机 8188 · 编辑来源");
    expect(mocks.invoke).toHaveBeenCalledWith("open_comfy_editor_window", {
      connectionId: first.connectionId,
      url: first.editorUrl,
      name: first.name,
    });
    await click("运行应用");
    expect(calls("run")).toEqual(
      ["b", "a", "b"].map((connectionId) => ({
        appId: app.appId,
        connectionId,
        values: ["edited"],
      }))
    );
    expect(location().element.value).toBe("b");
  });

  it("删除默认连接后要求重选，保留表单，取回旧结果仍只提交原运行记录", async () => {
    await input("提示词").setValue("keep me");
    await click("管理连接");
    await click("删除连接");
    await click("完成");
    expect(calls("removeConnection")).toEqual([{ connectionId: "a" }]);
    expect(button("运行应用").element.disabled).toBe(true);
    expect(input("提示词").element.value).toBe("keep me");
    await location().setValue("b");
    await click("设为默认");
    await click("重取结果");
    expect(mocks.query).toHaveBeenCalledWith("comfyui", "runs", {
      appId: app.appId,
    });
    await wrapper.get('[role="dialog"] button').trigger("click");
    await flushPromises();
    expect(calls("refetch")).toEqual([{ runId: record.runId }]);
    expect(wrapper.get("main img").attributes("src")).toBe("refetch.png");
    expect(location().element.value).toBe("b");
    await click("运行应用");
    expect(calls("run")).toEqual([
      { appId: app.appId, connectionId: "b", values: ["keep me"] },
    ]);
  });

  it("等待期间编辑同一连接，结果仍标注提交时的地址，新地址用于后续操作", async () => {
    let finish!: (ids: string[]) => void;
    mocks.execute.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        finish = resolve;
      })
    );
    await click("运行应用");
    await click("管理连接");
    await input("本机端口").setValue("9191");
    const replacement = local(9191, "a");
    mocks.execute.mockResolvedValueOnce(replacement);
    await click("保存连接");
    expect(calls("saveConnection")).toEqual([
      { kind: "local", connectionId: "a", port: 9191 },
    ]);
    await click("完成");
    finish(["original"]);
    await flushPromises();
    expect(wrapper.get("main img").attributes("src")).toBe("original.png");
    expect(wrapper.get(`main [title="${first.apiBaseUrl}"]`).text()).toContain(
      first.name
    );
    expect(location().attributes("title")).toBe(replacement.apiBaseUrl);
  });

  it("按连接 ID 取历史，重复收藏沿用后台返回的应用", async () => {
    await click("运行历史");
    expect(mocks.query).toHaveBeenCalledWith("comfyui", "recent", {
      connectionId: "a",
    });
    await click("收藏应用");
    expect(calls("capture")).toEqual([
      { connectionId: "a", promptId: "original", name: app.name },
    ]);
    await click("移除收藏");
    expect(calls("remove")).toEqual([{ appId: app.appId }]);
    expect(button("运行应用").element.disabled).toBe(true);
  });

  it("远程地址保留反代路径，API 和编辑器独立测试与打开", async () => {
    await click("管理连接");
    await click("新增连接");
    await wrapper
      .findAll('[role="radiogroup"] label')
      .find((label) => label.text() === "远程自建")!
      .get("input")
      .setValue(true);
    await input("连接名称").setValue(remote.name);
    await input("API 基址").setValue(remote.apiBaseUrl);
    await input("编辑器网址").setValue(remote.editorUrl);
    mocks.execute.mockResolvedValueOnce(remote);
    await click("保存连接");
    expect(calls("saveConnection")).toEqual([
      {
        kind: "remote",
        name: remote.name,
        apiBaseUrl: remote.apiBaseUrl,
        editorUrl: remote.editorUrl,
      },
    ]);
    mocks.execute.mockResolvedValueOnce({
      api: { ok: false, message: "401" },
      editor: { ok: true, message: "200" },
    });
    await click("测试连接");
    expect(calls("testConnection")).toEqual([{ connectionId: "gpu" }]);
    const status = wrapper.get('[role="dialog"] [role="status"]');
    expect(status.text()).toMatch(/API.*401.*编辑器.*200/);
    await click("完成");
    await location().setValue("gpu");
    await click("设为默认");
    await click("工作室");
    expect(mocks.invoke).toHaveBeenCalledWith("open_comfy_editor_window", {
      connectionId: remote.connectionId,
      url: remote.editorUrl,
      name: remote.name,
    });
  });

  it("远端按所选连接读取历史、收藏和导入 API 工作流", async () => {
    await selectRemote();
    await click("运行历史");
    expect(mocks.query).toHaveBeenCalledWith("comfyui", "recent", {
      connectionId: remote.connectionId,
    });
    const captured = { ...app, defaultConnectionId: remote.connectionId };
    mocks.execute.mockResolvedValueOnce(captured);
    await click("收藏应用");
    expect(calls("capture")).toEqual([
      {
        connectionId: remote.connectionId,
        promptId: "original",
        name: app.name,
      },
    ]);
    const json = JSON.stringify({ 1: { class_type: "SaveImage", inputs: {} } });
    mocks.readWorkflow.mockResolvedValueOnce({ name: "output.json", json });
    wrapper
      .getComponent({ name: "DropZone" })
      .vm.$emit("drop", ["output.json"]);
    await flushPromises();
    mocks.execute.mockResolvedValueOnce({ ...captured, name: "output" });
    await click("添加应用");
    expect(calls("importFile")).toEqual([
      { connectionId: remote.connectionId, content: json, name: "output" },
    ]);
  });

  it("画廊传图后手动确认远程运行，取消保留输入，确认只发送展示时的地址和参数", async () => {
    await click("运行历史");
    mocks.execute.mockResolvedValueOnce({
      ...app,
      inputs: [...app.inputs, { kind: "image", label: "原图", initial: "" }],
    });
    await click("收藏应用");
    await selectRemote();
    const image = {
      appId: app.appId,
      index: 1,
      assetId: "gallery-image",
      url: "preview.png",
    };
    await workflowImage.send(router, image);
    await flushPromises();
    expect(wrapper.get(".params img").attributes("src")).toBe("preview.png");
    await input("提示词").setValue("edited");
    await click("运行应用");
    const confirmation = wrapper.get('[role="dialog"]').text();
    expect(confirmation).toContain(remote.apiBaseUrl);
    expect(confirmation).toContain(app.name);
    expect(confirmation).toMatch(/1\s*张/);
    expect(confirmation).toContain("费用");
    await click("取消");
    expect(calls("run")).toEqual([]);
    expect(location().element.value).toBe(remote.connectionId);
    await click("运行应用");
    // 确认期间从画廊送来的下一张图留给下次运行。
    await router.push("/media-generator");
    await workflowImage.send(router, {
      ...image,
      assetId: "later-image",
      url: "later.png",
    });
    await flushPromises();
    expect(wrapper.get(".params img").attributes("src")).toBe(image.url);
    wrapper.getComponent(ComfyConnectionDialog).vm.$emit("saved", {
      ...remote,
      apiBaseUrl: "https://example.com/replacement",
    });
    await click("确认运行");
    expect(calls("run")).toEqual([
      {
        appId: app.appId,
        connectionId: remote.connectionId,
        confirmedApiBaseUrl: remote.apiBaseUrl,
        values: ["edited", "gallery-image"],
      },
    ]);
    expect(location().element.value).toBe(first.connectionId);
    expect(wrapper.get(".params img").attributes("src")).toBe("later.png");
  });

  it("同一连接改址后重新确认，旧任务从原地址重取，当前结果可送作参考图", async () => {
    await selectRemote();
    await click("设为默认");
    await click("运行应用");
    await click("确认运行");
    const replacement = { ...remote, apiBaseUrl: "https://example.com/next" };
    wrapper.getComponent(ComfyConnectionDialog).vm.$emit("saved", replacement);
    await flushPromises();
    await click("运行应用");
    expect(calls("run")).toHaveLength(1);
    expect(wrapper.get('[role="dialog"]').text()).toContain(
      replacement.apiBaseUrl
    );
    await click("确认运行");
    expect(calls("run").map((args) => args.confirmedApiBaseUrl)).toEqual([
      remote.apiBaseUrl,
      replacement.apiBaseUrl,
    ]);
    mocks.query.mockResolvedValueOnce([{ ...record, target: remote }]);
    await click("重取结果");
    const original = wrapper.get('[role="dialog"] button');
    expect(original.text()).toContain(remote.apiBaseUrl);
    mocks.execute.mockResolvedValueOnce(["one", "two"]);
    await original.trigger("click");
    await flushPromises();
    expect(calls("refetch")).toEqual([{ runId: record.runId }]);
    expect(wrapper.get("main").text()).toContain(remote.apiBaseUrl);
    expect(location().attributes("title")).toBe(replacement.apiBaseUrl);
    await wrapper.get('img[alt="结果 2"]').trigger("click");
    const send = vi.spyOn(mediaReference, "send").mockResolvedValue(undefined);
    await click("用作参考图");
    expect(send).toHaveBeenCalledExactlyOnceWith(
      router,
      expect.objectContaining({ id: "two" })
    );
  });
});
