import { expect, it, vi } from "vitest";
import { useTopicNamer } from "../useTopicNamer";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: vi.fn() },
}));
it("shares the pending state across sidebar views and allows retry after failure", async () => {
  const { generate } = useTopicNamer(),
    { isGenerating } = useTopicNamer();
  const cmd = { sessionId: "s", activeLeafId: "u2", expectedRevision: 3 };
  let fail!: (e: Error) => void;
  vi.mocked(backgroundJsRuntimeBridge.call)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    )
    .mockResolvedValueOnce("标题");
  const first = generate(cmd);
  expect(isGenerating("s")).toBe(true);
  await expect(generate(cmd)).rejects.toThrow("会话标题正在生成");
  fail(new Error("模型忙"));
  await expect(first).rejects.toThrow("模型忙");
  expect(isGenerating("s")).toBe(false);
  expect(await generate(cmd)).toBe("标题");
  expect(backgroundJsRuntimeBridge.call).toHaveBeenCalledTimes(2);
});
