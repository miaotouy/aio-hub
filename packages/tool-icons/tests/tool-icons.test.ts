import { createSSRApp, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import { LlmChatIcon, RecallIcon } from "../src";

async function render(icon: Component, props: Record<string, unknown> = {}) {
  return renderToString(createSSRApp({ render: () => h(icon, props) }));
}

function attr(markup: string, name: string): string | undefined {
  return markup.match(new RegExp(`<svg[^>]*\\s${name}="([^"]*)"`))?.[1];
}

describe("工具图标组件参数与 Lucide 一致", () => {
  it("默认渲染为 24 网格的线性装饰图标", async () => {
    const markup = await render(RecallIcon);

    expect(attr(markup, "viewBox")).toBe("0 0 24 24");
    expect(attr(markup, "width")).toBe("24");
    expect(attr(markup, "height")).toBe("24");
    expect(attr(markup, "fill")).toBe("none");
    expect(attr(markup, "stroke")).toBe("currentColor");
    expect(attr(markup, "stroke-width")).toBe("2");
    expect(attr(markup, "aria-hidden")).toBe("true");
    expect(markup).toMatch(/<(?:path|circle|rect|line|polyline|polygon|ellipse)\b/);
  });

  it("响应调用处传入的 size、color 和两种写法的线宽", async () => {
    const camel = await render(LlmChatIcon, {
      size: 16,
      color: "red",
      strokeWidth: 1.5,
    });
    // 模板里写 :stroke-width 时以短横线形式传入
    const kebab = await render(LlmChatIcon, { "stroke-width": 2.5 });

    expect(attr(camel, "width")).toBe("16");
    expect(attr(camel, "height")).toBe("16");
    expect(attr(camel, "stroke")).toBe("red");
    expect(attr(camel, "stroke-width")).toBe("1.5");
    expect(attr(kebab, "stroke-width")).toBe("2.5");
  });

  it("absoluteStrokeWidth 按尺寸换算，保持屏幕上的线宽", async () => {
    const markup = await render(LlmChatIcon, {
      size: 48,
      absoluteStrokeWidth: true,
    });

    expect(attr(markup, "stroke-width")).toBe("1");
  });

  it("保留调用处的 class 与 style，带 aria 标签时不再标记为装饰", async () => {
    const markup = await render(LlmChatIcon, {
      class: "title-icon",
      style: { verticalAlign: "middle" },
      "aria-label": "LLM 对话",
    });
    const classes = attr(markup, "class")?.split(/\s+/) ?? [];

    expect(classes.filter((name) => name === "title-icon")).toHaveLength(1);
    expect(classes).toContain("aiohub-icon-llm-chat");
    expect(attr(markup, "style")).toContain("vertical-align:middle");
    expect(attr(markup, "aria-label")).toBe("LLM 对话");
    expect(markup).not.toContain('aria-hidden="true"');
  });
});
