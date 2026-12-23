import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus, { ElMessageBox, ElSelect } from "element-plus";
import { expect, it, vi } from "vitest";
import { invoke } from "@/platform/native/core";
import { pushTag } from "../composables/useGitOverview";
import RepoTagList from "./RepoTagList.vue";

vi.mock("../composables/useGitOverview", async () => ({
  lastTagPush: (await import("vue")).ref(null),
  pushTag: vi.fn(async () => true),
}));

it("keeps push actions bound to the selected remote when the first lookup finishes last", async () => {
  let resolveOrigin!: (refs: Record<string, string>) => void;
  const origin = new Promise<Record<string, string>>((resolve) => {
    resolveOrigin = resolve;
  });
  vi.mocked(invoke).mockImplementation(async (_, args) =>
    args && "remoteName" in args && args.remoteName === "origin"
      ? origin
      : { release: "different-object" }
  );
  const confirm = vi
    .spyOn(ElMessageBox, "confirm")
    .mockResolvedValue(
      "confirm" as Awaited<ReturnType<typeof ElMessageBox.confirm>>
    );
  const wrapper = mount(RepoTagList, {
    props: {
      repoPath: "E:/repo",
      remotes: [{ name: "backup" }, { name: "origin" }],
      tags: [
        { name: "release", hash: "commit", objectId: "annotation" },
        { name: "next", hash: "commit", objectId: "commit" },
      ],
    },
    global: { plugins: [ElementPlus] },
  });
  try {
    expect(invoke).toHaveBeenCalledWith("git_get_remote_tags", {
      path: "E:/repo",
      remoteName: "origin",
    });
    wrapper.getComponent(ElSelect).vm.$emit("update:modelValue", "backup");
    await flushPromises();
    resolveOrigin({ next: "commit" });
    await flushPromises();
    const actions = wrapper.findAll('button[aria-label^="推送 "]');
    expect(actions).toHaveLength(1);
    await actions[0].trigger("click");
    await flushPromises();
    expect(pushTag).toHaveBeenCalledExactlyOnceWith(
      "E:/repo",
      "next",
      "backup"
    );
  } finally {
    confirm.mockRestore();
    wrapper.unmount();
  }
});
