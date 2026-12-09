// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FFmpegOutputEstimate from "../components/FFmpegOutputEstimate.vue";
import { buildExecutionPlan } from "../../../shared/ffmpeg/execution-plan";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), remove: vi.fn() }));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/native/fs", () => ({
  mkdir: vi.fn(),
  remove: mocks.remove,
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "/app" }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
}));
const plan = buildExecutionPlan(
  {
    mode: "video",
    inputPath: "/input.mp4",
    outputPath: "/out.mp4",
    ffmpegPath: "ffmpeg",
    hwaccel: false,
    crf: 26,
  },
  { durationSec: 40 }
);
const create = () =>
  mount(FFmpegOutputEstimate, {
    props: {
      plan,
      metadata: { duration: 40, size: 1000000, hasAudio: false },
      custom: false,
      disabled: false,
    },
    global: {
      stubs: { "el-button": { template: "<button><slot /></button>" } },
    },
  });
beforeEach(() => {
  vi.clearAllMocks();
});

describe("输出采样生命周期", () => {
  it("完成后展示实测预估并清理专用目录", async () => {
    mocks.invoke.mockImplementation(async (method: string) =>
      method === "get_media_metadata"
        ? { size: 200000, duration: 4 }
        : undefined
    );
    const wrapper = create();
    await wrapper.find("button").trigger("click");
    await flushPromises();
    expect(
      mocks.invoke.mock.calls.filter(([method]) => method === "run_ffmpeg_plan")
    ).toHaveLength(3);
    expect(wrapper.text()).toContain("1.91 MiB");
    expect(wrapper.text()).toContain("增大 100%");
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.stringContaining("/app/temp/ffmpeg-estimate/"),
      { recursive: true }
    );
    wrapper.unmount();
  });
  it("参数变化时停止采样，迟到结果保持失效并执行清理", async () => {
    let finish!: () => void;
    const running = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mocks.invoke.mockImplementation((method: string) =>
      method === "run_ffmpeg_plan" ? running : Promise.resolve()
    );
    const wrapper = create();
    await wrapper.find("button").trigger("click");
    await flushPromises();
    await wrapper.setProps({ plan: { ...plan, outputArgs: ["-crf", "30"] } });
    expect(mocks.invoke).toHaveBeenCalledWith("kill_ffmpeg_process", {
      taskId: expect.stringContaining("estimate-"),
    });
    finish();
    await flushPromises();
    expect(
      mocks.invoke.mock.calls.filter(([method]) => method === "run_ffmpeg_plan")
    ).toHaveLength(1);
    expect(wrapper.text()).toContain("待预估");
    expect(mocks.remove).toHaveBeenCalledOnce();
    wrapper.unmount();
  });
});
