import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import PluginCard from "../PluginCard.vue";
import type { PluginProxy } from "@/services/plugin-types";

describe("PluginCard diagnostics", () => {
  it("keeps failed plugin controls usable and puts technical context behind an explicit disclosure", async () => {
    const plugin = {
      id: "test-sidecar",
      name: "Test Sidecar",
      description: "test",
      installPath: "plugins/test-sidecar",
      enabled: false,
      desiredEnabled: true,
      runtimeStatus: "failed",
      devMode: true,
      isBroken: true,
      manifest: {
        id: "test-sidecar",
        name: "Test Sidecar",
        version: "1.0.0",
        description: "test",
        author: "test",
        type: "sidecar",
        host: { appVersion: ">=0.0.0", apiVersion: 3 },
        settingsSchema: { version: "1", properties: {} },
      },
      diagnostics: [
        {
          code: "PLUGIN_PROTOCOL_METHOD_UNSUPPORTED",
          severity: "error",
          title: "插件协议方法不匹配",
          message: "未知方法: submitOcrJob",
          details: [
            { label: "阶段", value: "启动" },
            { label: "安装目录", value: "plugins/test-sidecar" },
          ],
          resolution: "确认 manifest 与 Sidecar 来自同一次构建",
        },
      ],
    } as PluginProxy;

    const wrapper = mount(PluginCard, {
      props: { plugin },
      global: {
        stubs: {
          Avatar: true,
          ElButton: { template: "<button><slot /></button>" },
          ElIcon: { template: "<i><slot /></i>" },
          ElSwitch: {
            props: ["modelValue", "disabled", "loading"],
            emits: ["change"],
            template: `<button class="switch" :disabled="disabled" @click="$emit('change', !modelValue)" />`,
          },
          ElTag: { template: "<span><slot /></span>" },
          ElTooltip: { template: "<div><slot /></div>" },
        },
      },
    });

    // The enabled policy remains controllable even while the process is unavailable.
    const button = wrapper.get("button.switch");
    expect(button.attributes("disabled")).toBeUndefined();
    await button.trigger("click");
    expect(wrapper.emitted("toggle")).toHaveLength(1);
    const settings = wrapper
      .findAll("button")
      .find((button) => button.text() === "设置")!;
    await settings.trigger("click");
    expect(wrapper.emitted("settings")).toHaveLength(1);
    const disclosure = wrapper.get("details");
    expect(disclosure.attributes("open")).toBeUndefined();
    expect(disclosure.text()).toContain("PLUGIN_PROTOCOL_METHOD_UNSUPPORTED");
  });
});
