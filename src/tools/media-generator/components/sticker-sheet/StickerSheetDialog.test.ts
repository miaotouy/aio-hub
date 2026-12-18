// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { builtinSheets } from "../../sheetPresets";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { computed, nextTick, reactive, ref } from "vue";
import { ElButton, ElRadio, ElRadioGroup, ElSelect } from "element-plus";
import type { AgentAsset, AssetGroup } from "@/shared/agents/types";
import StickerSheetDialog from "./StickerSheetDialog.vue";

interface Role {
  id: string;
  name: string;
  assetGroups: AssetGroup[];
  assets: Partial<AgentAsset>[];
}
const roles = reactive<Role[]>([]);
const users = reactive<{ id: string; name: string }[]>([]);
const current = ref("a"),
  effective = ref("p");
const findRole = (id: string) => roles.find((role) => role.id === id);
const findUser = (id: string) => users.find((user) => user.id === id);
const loadAgents = vi.fn(),
  loadProfiles = vi.fn(),
  restore = vi.fn(),
  addMaterial = vi.fn(),
  chooseFolder = vi.fn();
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    sortedAgents: roles,
    getAgentById: findRole,
    loadAgents,
    saveAgentDraft: (id: string, update: (role: Role) => Partial<Role>) => {
      const role = findRole(id)!;
      Object.assign(role, update(role));
    },
  }),
}));
vi.mock("@/tools/user-profile-manager/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({
    sortedProfiles: users,
    getProfileById: findUser,
    loadProfiles,
  }),
}));
vi.mock("@/tools/llm-chat/components/materials/chatMaterials", () => ({
  useMaterialOwners: () => ({
    agent: computed(() => findRole(current.value)),
    profile: computed(() => findUser(effective.value)),
  }),
}));
vi.mock("@/tools/agent-manager/services/agentPrivateAssetClient", () => ({
  restoreAgentPrivateAssets: (...args: unknown[]) => restore(...args),
}));
vi.mock("@/tools/agent-manager/utils/agentAssetUtils", () => ({
  resolveAgentAvatarPath: () => null,
}));
vi.mock("@/tools/user-profile-manager/utils/profileAssetUtils", () => ({
  resolveProfileAvatarPath: () => null,
}));
vi.mock("@/platform/modules/dialog", () => ({
  showOpenDirectory: () => chooseFolder(),
}));
vi.mock("@/services/imageLibrary", () => ({
  addMaterial: (...args: unknown[]) => addMaterial(...args),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.resetAllMocks();
  current.value = "a";
  effective.value = "p";
  roles.splice(
    0,
    roles.length,
    ...["a", "b"].map((id) => ({
      id,
      name: "小橘",
      assets: [],
      assetGroups: [{ id: `group-${id}`, displayName: "表情包" }],
    }))
  );
  users.splice(
    0,
    users.length,
    ...["p", "q"].map((id) => ({ id, name: "晴天" }))
  );
  restore.mockImplementation(async (id: string, { assets }: Role) => ({
    directory: id,
    changes: assets.map(({ path }, i) => ({
      slot: `assets.${i}.path`,
      expected: path,
      value: `assets/${path}`,
    })),
  }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
    cb({ arrayBuffer: async () => new ArrayBuffer(4) } as Blob)
  );
});

function open(
  managedProfile?: (typeof users)[number],
  sheetPlan?: (typeof builtinSheets)[number]
) {
  const source = document.createElement("canvas");
  source.width = source.height = sheetPlan ? 400 : 1;
  const wrapper = mount(StickerSheetDialog, {
    props: { source, managedProfile, sheetPlan },
    global: {
      components: { ElButton, ElRadioGroup, ElRadio, ElSelect },
      stubs: {
        BaseDialog: {
          template: "<div><slot name='content'/><slot name='footer'/></div>",
        },
        Avatar: true,
        ElInputNumber: true,
        ElOption: true,
        ElButtonGroup: true,
        ElSwitch: true,
        ElPopover: true,
      },
    },
  });
  const select = (n = 0) => wrapper.findAllComponents(ElSelect)[n];
  const choose = async (id: string, n = 0) => {
    select(n).vm.$emit("update:modelValue", id);
    await nextTick();
  };
  const switchTo = async (kind: string) =>
    wrapper.get(`input[value="${kind}"]`).setValue(true);
  const submit = wrapper.get<HTMLButtonElement>(".actions .el-button--primary");
  const save = async () => {
    await submit.trigger("click");
    await flushPromises();
  };
  return { wrapper, select, choose, switchTo, submit, save };
}

it("resets the old group and writes only the selected role's private files and group, even after a chat switch", async () => {
  roles[1].assets.push({ id: "表情_01" });
  const { choose, switchTo, select, save, wrapper } = open();
  await switchTo("agent");
  expect(select().props("modelValue")).toBe("a");
  await choose("group-a", 1);
  await choose("b");
  expect(select(1).props("modelValue")).toBe("default");
  await choose("group-b", 1);
  await switchTo("public");
  current.value = "";
  await switchTo("agent");
  await save();
  expect(restore).toHaveBeenCalledWith("b", expect.anything(), {
    "表情_01_2.png": expect.any(ArrayBuffer),
  });
  expect(roles[0].assets).toEqual([]);
  expect(roles[1].assets[1]).toMatchObject({
    group: "group-b",
    path: "assets/表情_01_2.png",
  });
  expect(wrapper.emitted("close")).toHaveLength(1);
});

it("keeps the managed profile local to this dialog and submits the chosen same-name profile once", async () => {
  const { choose, switchTo, select, submit, wrapper } = open(users[0]);
  expect(select().props("modelValue")).toBe("p");
  await choose("q");
  await switchTo("agent");
  await switchTo("profile");
  users.reverse();
  await submit.trigger("click");
  await submit.trigger("click");
  await flushPromises();
  expect(addMaterial).toHaveBeenCalledTimes(1);
  expect(addMaterial).toHaveBeenCalledWith(
    { kind: "profile", id: "q" },
    "表情_01.png",
    expect.any(Uint8Array)
  );
  expect(effective.value).toBe("p");
  expect(wrapper.emitted("close")).toHaveLength(1);
});

it("handles late defaults without overriding manual selection, then blocks deleted targets and stale groups", async () => {
  const initialRoles = roles.splice(0),
    initialUsers = users.splice(0);
  let finish!: (ok: boolean) => void;
  loadAgents.mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    })
  );
  loadProfiles.mockImplementation(async () => {
    users.push(...initialUsers);
    return true;
  });
  const { choose, switchTo, select, submit, save, wrapper } = open();
  expect(loadAgents).not.toHaveBeenCalled();
  expect(loadProfiles).not.toHaveBeenCalled();
  await switchTo("profile");
  await choose("q");
  roles.push(...initialRoles);
  finish(true);
  await flushPromises();
  expect(select().props("modelValue")).toBe("q");
  users.pop();
  await nextTick();
  expect(submit.element.disabled).toBe(true);
  await switchTo("agent");
  expect(select().props("modelValue")).toBe("a");
  await choose("group-a", 1);
  roles[0].assetGroups = [];
  await nextTick();
  expect(submit.element.disabled).toBe(true);
  const create = async () =>
    wrapper
      .findAll("button")
      .find((b) => b.text() === "新建分组")!
      .trigger("click");
  await create();
  await wrapper.get(".new-group").setValue("新分组");
  await choose("b");
  expect(select(1).props("modelValue")).toBe("default");
  await create();
  await wrapper.get(".new-group").setValue("all");
  expect(submit.element.disabled).toBe(true);
  await wrapper.get(".new-group").setValue("开心");
  await save();
  expect(roles[1].assetGroups).toContainEqual({
    id: "开心",
    displayName: "开心",
  });
  expect(roles[1].assets[0].group).toBe("开心");
});

it("keeps edits after directory cancellation and a failed import, with public saving available without owners", async () => {
  roles.splice(0);
  users.splice(0);
  loadAgents.mockResolvedValue(false);
  loadProfiles.mockResolvedValue(true);
  chooseFolder.mockResolvedValue(null);
  const { wrapper, save, switchTo, submit } = open();
  const checkbox = wrapper.get('.piece input[type="checkbox"]');
  await checkbox.setValue(false);
  expect(submit.element.disabled).toBe(true);
  await checkbox.setValue(true);
  await wrapper.get(".name").setValue("微笑");
  await save();
  expect(chooseFolder).toHaveBeenCalledOnce();
  await switchTo("agent");
  expect(submit.element.disabled).toBe(true);
  await switchTo("profile");
  expect(submit.element.disabled).toBe(true);
  await switchTo("public");
  addMaterial.mockRejectedValueOnce(Error("full"));
  await save();
  expect(wrapper.emitted("close")).toBeUndefined();
  await save();
  expect(addMaterial).toHaveBeenLastCalledWith(
    { kind: "public" },
    "微笑.png",
    expect.any(Uint8Array)
  );
  expect(wrapper.emitted("close")).toHaveLength(1);
});

it("does not recreate a selected group removed while the image is being encoded", async () => {
  const { choose, switchTo, submit, wrapper } = open();
  await switchTo("agent");
  await choose("group-a", 1);
  const request = submit.trigger("click");
  roles[0].assetGroups = [];
  await request;
  await flushPromises();
  expect(restore).not.toHaveBeenCalled();
  expect(wrapper.emitted("close")).toBeUndefined();
  expect(submit.element.disabled).toBe(true);
});

it("keeps original positions after exclusions and swaps, and resumes a partially saved batch", async () => {
  const { wrapper, switchTo, save } = open(undefined, builtinSheets[0]);
  const zones = wrapper.findAll(".zone");
  expect(zones).toHaveLength(16);
  await zones[1].trigger("click");
  await zones[4].trigger("click");
  await zones[6].trigger("pointerenter");
  await wrapper
    .findAll("button")
    .find((b) => b.text() === "交换名称")!
    .trigger("click");
  await zones[7].trigger("click");
  await switchTo("public");
  addMaterial
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("full"));
  await save();
  expect(wrapper.emitted("close")).toBeUndefined();
  await save();
  expect(addMaterial.mock.calls.map((c) => c[1])).toEqual([
    "探头.png",
    "点赞.png",
    "点赞.png",
    "比心.png",
    "疑问.png",
    "嫌弃.png",
    "无语.png",
    ...builtinSheets[0].cells.slice(8).map((c) => c.name + ".png"),
  ]);
  expect(builtinSheets[0].cells[6].name).toBe("无语");
  expect(wrapper.emitted("close")).toHaveLength(1);
});
it("skips excluded cells on Enter and leaves IME composition in place", async () => {
  const { wrapper } = open(undefined, builtinSheets[0]);
  const zones = wrapper.findAll(".zone");
  await zones[1].trigger("click");
  await zones[0].trigger("pointerenter");
  const input = wrapper.get<HTMLInputElement>(".name");
  await input.trigger("keydown", { key: "Enter", isComposing: true });
  expect(input.element.value).toBe("探头");
  await input.trigger("keydown", { key: "Enter" });
  expect(input.element.value).toBe("点赞");
  await input.trigger("keydown", { key: "Enter", shiftKey: true });
  expect(input.element.value).toBe("探头");
});
