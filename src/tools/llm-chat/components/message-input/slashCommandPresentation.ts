// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { Zap } from "lucide-vue-next";
import type { SlashCommandItem } from "../../types/slash-command";

export function presentSlashCommand(item: SlashCommandItem) {
  return {
    icon: item.icon ?? Zap,
    title: item.displayName,
    description: item.description,
    group: item.scope === "system" ? undefined : item.categoryLabel,
    delivery: item.autoSend ? "自动发送" : undefined,
  };
}
