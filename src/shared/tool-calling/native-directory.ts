// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AgentKnowledgeAccess } from "../knowledge/types";
import type { MethodMetadata } from "../../services/types";
import type { ToolCallConfig } from "../agents/types";
import type { ToolDefinitionInput } from "./protocol";
import { isNativeToolMethod } from "./native-declarations";

export const LOAD_TOOLS = "load_tools";
export const PATCH = "apply_patch";
export const ORCHESTRATE = "orchestrate";
/** Keep exact function names in the model receipt and expanded details. */
export const SCRIPT_CALL_OPTIONS = "\n本轮函数名：";
export const SCRIPT_LIMITS = {
  calls: 256,
  concurrency: 3,
  memoryMiB: 64,
  stackKiB: 512,
  computeMs: 500,
} as const;
export const fileActions = {
  add: "write",
  update: "apply_diff",
  move: "transfer",
  delete: "delete_file",
} as const;

export function nativeBatchTools(
  primary: ToolDefinitionInput[],
  config?: ToolCallConfig
): ToolDefinitionInput[] {
  const methods: MethodMetadata[] = [];
  const files = primary
    .filter((tool) => tool.toolId === "aio-file-operator")
    .flatMap((tool) => tool.methods);
  const actions = Object.entries(fileActions).filter(([, method]) =>
    files.some((m) => m.name === method && isNativeToolMethod(m))
  );
  if (actions.some(([action]) => action === "update")) {
    const instructions: Record<string, string> = {
      add: "add 提供 content，仅新建",
      update: "update 按 apply_diff 填 edits，按行改须带 expectedContentHash",
      move: "move 提供 targetPath，目标须为空缺路径",
      delete: "delete 移入回收站",
    };
    methods.push({
      name: PATCH,
      displayName: "多文件补丁",
      agentCallable: true,
      returnType: "object",
      description:
        "1 至 64 项文件操作，按顺序逐项审批并写入。失败即停，保留已完成项。单文件用 apply_diff。",
      parameters: [
        {
          name: "files",
          type: "array",
          required: false,
          description:
            "每项含 path 和 action。" +
            actions.map(([action]) => instructions[action]).join("；"),
        },
        {
          name: "preflight",
          type: "boolean",
          required: false,
          description: "仅预览，files 限 1–32 个不同文件的 update，返回 planId",
        },
        {
          name: "planId",
          type: "string",
          required: false,
          description:
            "提交时只传本轮预览的 planId。先复核全部文件，再逐项写入",
        },
      ],
    });
  }
  if (
    config?.nativeOrchestration === true &&
    primary.some((tool) =>
      tool.methods.some((m) => supportsScriptCall(tool, m))
    )
  ) {
    methods.push({
      name: ORCHESTRATE,
      displayName: "工具编排",
      agentCallable: true,
      returnType: "object",
      description:
        "隔离 JS 仅串联已加载的 AIO 内置工具。VCP 桥接（vcp_ 开头）、外部插件和聊天运行时方法请在脚本外直接调用。await call('函数名',参数对象) 得到原始 JSON。使用完整函数名或唯一的方法短名。无宿主、文件或网络 API。显式 return 最终数据。" +
        `最多 ${SCRIPT_LIMITS.calls} 次子调用，remainingCalls() 查剩余额度。每段计算 ${SCRIPT_LIMITS.computeMs}ms，内存 ${SCRIPT_LIMITS.memoryMiB} MiB，栈 ${SCRIPT_LIMITS.stackKiB} KiB。工具各自计时，审批等待单独处理。`,
      parameters: [
        {
          name: "code",
          type: "string",
          required: true,
          description: `异步函数体。等待全部调用后再返回，遗留排队调用会跳过并报错。依赖操作逐次 await，独立任务最多 ${SCRIPT_LIMITS.concurrency} 路并行。业务失败可用 try/catch 处理。Promise.all 遇错后队列仍可继续，逐项核对用 await Promise.allSettled。拒绝、撤权、取消或超限会停止编排，已成功操作仍生效。`,
        },
      ],
    });
  }
  return methods.length
    ? [{ toolId: "chat-runtime", toolName: "批量操作", methods }]
    : [];
}

export function methodDelivery(
  toolId: string,
  method: MethodMetadata,
  config?: ToolCallConfig
) {
  const preference = config?.methodDelivery?.[toolId + "_" + method.name];
  if (preference === "deferred" || preference === "always") return preference;
  if (
    config?.overrides?.[toolId]?.enabled ||
    config?.overrides?.[toolId + ":" + method.name]?.enabled
  )
    return "always";
  return method.nativeDirectory?.delivery ?? "always";
}

function isBuiltinMethod(tool: ToolDefinitionInput, method: MethodMetadata) {
  return (
    tool.toolId !== "chat-runtime" &&
    !tool.toolId.startsWith("vcp:") &&
    tool.factoryId !== "vcp-bridge" &&
    !tool.factoryId?.startsWith("plugin:") &&
    method.bridgeNative === undefined
  );
}

export const supportsMethodDelivery = isBuiltinMethod;

export function supportsScriptCall(
  tool: ToolDefinitionInput,
  method: MethodMetadata
) {
  return isBuiltinMethod(tool, method) && isNativeToolMethod(method);
}

/** Input contains only the caller's enabled methods. Delivery never grants access. */
export function nativeDirectory(
  definitions: ToolDefinitionInput[],
  config?: ToolCallConfig,
  access?: AgentKnowledgeAccess
) {
  // Apply scope restrictions before constructing the visible group index.
  if (
    config?.semanticSearch &&
    (!access?.enabled || !access.allowedLibraryIds?.length)
  ) {
    definitions = definitions.map((tool) => ({
      ...tool,
      methods: tool.methods.filter((method) => !method.searchBinding?.scope),
    }));
  }
  const deferred = new Map<string, ToolDefinitionInput[]>();
  const primary: ToolDefinitionInput[] = [];
  let count = 0,
    explicit = false;
  for (const tool of definitions) {
    const methods = [];
    const parts = new Map<string, ToolDefinitionInput>();
    for (const method of tool.methods) {
      if (
        !supportsMethodDelivery(tool, method) ||
        methodDelivery(tool.toolId, method, config) !== "deferred"
      ) {
        methods.push(method);
        continue;
      }
      const group = method.nativeDirectory?.group ?? tool.toolId;
      explicit ||=
        config?.methodDelivery?.[tool.toolId + "_" + method.name] ===
        "deferred";
      let part = parts.get(group);
      if (!part) {
        part = { ...tool, methods: [] };
        parts.set(group, part);
        const batch = deferred.get(group) ?? [];
        batch.push(part);
        deferred.set(group, batch);
      }
      part.methods.push(method);
      count++;
    }
    if (methods.length) primary.push({ ...tool, methods });
  }
  if (
    !count ||
    config?.maxIterations === 1 ||
    (!explicit && (count < 3 || !primary.length))
  )
    return {
      primary: definitions,
      deferred: new Map<string, ToolDefinitionInput[]>(),
    };
  const guide = Array.from(
    deferred,
    ([key, tools]) =>
      key +
      "：" +
      tools
        .flatMap((t) => t.methods.map((m) => m.displayName || m.name))
        .join("、")
  ).join("；");
  const exampleTool = deferred.values().next().value![0];
  const exampleMethod = exampleTool.toolId + ":" + exampleTool.methods[0].name;
  primary.push({
    toolId: "chat-runtime",
    toolName: "按需工具",
    methods: [
      {
        name: LOAD_TOOLS,
        displayName: "加载工具",
        agentCallable: true,
        returnType: "object",
        description:
          "按组、方法名或具体用途发现工具。候选项用 methods 确认，调用时使用声明中的函数名。" +
          guide,
        parameters: [
          { name: "group", type: "string", description: "组名" },
          { name: "groups", type: "string[]", description: "多个组名" },
          {
            name: "methods",
            type: "string[]",
            description: "可填目录中的中文名或方法标识，重名时按组加载",
          },
          {
            name: "query",
            type: "string",
            description:
              "按具体用途查找，或使用完整方法标识，如 " + exampleMethod,
          },
        ],
      },
    ],
  });
  return { primary, deferred };
}

/** Route the native shortcut to the original method, keeping its permissions and audit identity. */
export function projectFileSearch(
  tool: ToolDefinitionInput,
  config?: ToolCallConfig
) {
  if (
    tool.toolId !== "aio-file-operator" ||
    [
      tool.toolId,
      `${tool.toolId}:search_files`,
      `${tool.toolId}:search_content`,
    ].some((key) => config?.overrides?.[key]?.enabled)
  )
    return { tool };
  const names = tool.methods.find(
    (m) => m.name === "search_files" && isNativeToolMethod(m)
  );
  const content = tool.methods.find(
    (m) => m.name === "search_content" && isNativeToolMethod(m)
  );
  if (!names || !content) return { tool };
  const parameters = new Map(
    [...names.parameters, ...content.parameters].map((p) => [p.name, p])
  );
  const merged = {
    ...names,
    displayName: "搜索文件或正文",
    description:
      "pattern 查文件名和目录，* 递归列全目录，支持 ? 或子串；填 query 时查 UTF-8 正文，可同时按文件名过滤。遵循 .gitignore。",
    parameters: Array.from(parameters.values(), (p) => {
      if (p.name === "maxResults")
        return {
          ...p,
          description: "文件名默认 100，最多 1000；正文默认 40，最多 100",
        };
      if (p.name === "saveResult")
        return {
          ...p,
          description:
            "批量处理时保存本页 JSON，脚本直接读 relativePath。文件名读 hits，正文读 matches",
        };
      return { ...p, required: false };
    }),
  };
  return {
    content,
    tool: {
      ...tool,
      methods: tool.methods
        .filter((m) => m !== content)
        .map((m) => (m === names ? merged : m)),
    },
  };
}
