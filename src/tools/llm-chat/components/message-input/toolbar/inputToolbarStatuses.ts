// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { Brain, AtSign, Book, PencilLine, Sparkles } from "lucide-vue-next";
import { WebCanvasIcon } from "@aiohub/tool-icons";
import type { Component } from "vue";
import type { InputToolbarStatusId } from "../../../../../shared/chat/types/input-toolbar";

export const INPUT_TOOLBAR_STATUSES: {
  id: InputToolbarStatusId;
  label: string;
  icon: Component;
  sample: string;
  description: string;
}[] = [
  {
    id: "continuation-model",
    label: "续写模型",
    icon: Sparkles,
    sample: "续写模型",
    description: "选择续写模型后显示",
  },
  {
    id: "temporary-model",
    label: "临时模型",
    icon: AtSign,
    sample: "临时模型",
    description: "选择临时模型后显示",
  },
  {
    id: "thinking-control",
    label: "思考强度",
    icon: Brain,
    sample: "默认",
    description: "调节当前模型的思考强度",
  },
  {
    id: "canvas",
    label: "画布状态",
    icon: WebCanvasIcon,
    sample: "画布",
    description: "启用画布工具时显示",
  },
  {
    id: "context-tokens",
    label: "上下文 Token",
    icon: Book,
    sample: "12,480",
    description: "显示历史上下文的 Token 数量",
  },
  {
    id: "input-tokens",
    label: "输入 Token",
    icon: PencilLine,
    sample: "128",
    description: "显示当前输入的 Token 数量",
  },
];

const statusesById = new Map<string, (typeof INPUT_TOOLBAR_STATUSES)[number]>(
  INPUT_TOOLBAR_STATUSES.map((status) => [status.id, status])
);

export function resolveInputToolbarStatuses(ids: string[]) {
  return ids.flatMap((id) => {
    const status = statusesById.get(id);
    return status ? [status] : [];
  });
}
