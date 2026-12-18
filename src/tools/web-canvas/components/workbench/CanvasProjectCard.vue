<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import { computed } from "vue";
import {
  MoreHorizontal,
  ExternalLink,
  Trash2,
  CodeXml,
  AppWindow,
  RefreshCw,
  Play,
  BookOpen,
  ShoppingBag,
  PanelsTopLeft,
} from "lucide-vue-next";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import type { CanvasListItem } from "../../../../shared/canvas/types";

const props = defineProps<{
  canvas: CanvasListItem;
  viewMode: "grid" | "list";
  opened: boolean;
}>();

const emit = defineEmits<{
  (e: "open", code: boolean): void;
  (e: "delete"): void;
  (e: "open-vscode"): void;
  (e: "preview"): void;
  (e: "repair", action: "remove_index" | "reindex" | "restore_metadata"): void;
}>();

const relativeTime = computed(() => {
  return formatDistanceToNow(props.canvas.metadata.updatedAt, {
    addSuffix: true,
    locale: zhCN,
  });
});

const repair = computed(() => {
  switch (props.canvas.health) {
    case "missing":
      return { label: "移除失效索引", action: "remove_index" } as const;
    case "unindexed":
      return { label: "重新建立索引", action: "reindex" } as const;
    case "corrupted":
      return { label: "恢复元数据", action: "restore_metadata" } as const;
    default:
      return null;
  }
});
const icon = computed(() => {
  switch (props.canvas.metadata.template) {
    case "ledger-audit":
      return BookOpen;
    case "market-order":
      return ShoppingBag;
    case "blank-html":
      return PanelsTopLeft;
    default:
      return AppWindow;
  }
});
</script>

<template>
  <article class="canvas-project-card" :class="viewMode">
    <button
      class="open-project"
      :title="canvas.metadata.name"
      :disabled="canvas.health === 'missing' || canvas.health === 'corrupted'"
      @click="emit('open', false)"
    >
      <span class="symbol"><component :is="icon" :size="20" /></span>
      <span class="info">
        <span class="title">{{ canvas.metadata.name }}</span>
        <span class="details">{{ relativeTime }}更新</span>
      </span>
      <span class="opened" v-if="opened">已打开</span>
    </button>
    <div class="actions">
      <button
        v-if="repair"
        class="repair"
        @click="emit('repair', repair.action)"
      >
        <RefreshCw :size="14" />{{ repair.label }}
      </button>
      <template v-else>
        <button class="preview" @click="emit('open', false)">
          <Play :size="14" />预览
        </button>
        <button @click="emit('open', true)" aria-label="代码" title="打开代码">
          <CodeXml :size="16" /><span>代码</span>
        </button>
      </template>
      <button
        v-if="!repair"
        class="external"
        aria-label="在独立窗口打开"
        title="在独立窗口打开"
        @click="emit('preview')"
      >
        <ExternalLink :size="15" />
      </button>
      <el-dropdown :persistent="false" trigger="click">
        <button aria-label="更多操作" title="更多操作">
          <MoreHorizontal :size="17" />
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item @click="emit('open-vscode')"
              ><ExternalLink :size="14" /> 在 VS Code 中打开</el-dropdown-item
            >
            <el-dropdown-item divided @click="emit('delete')"
              ><Trash2 :size="14" /> 移到回收站</el-dropdown-item
            >
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </article>
</template>

<style scoped lang="scss">
.canvas-project-card {
  display: flex;
  min-width: 0;
  align-items: center;
  border: 1px solid var(--border-color);
  border-radius: 9px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  &:hover,
  &:focus-within {
    border-color: color-mix(
      in srgb,
      var(--el-color-primary) 58%,
      var(--border-color)
    );
  }
  button {
    border: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }
  .open-project {
    flex: 1;
    min-width: 0;
    text-align: left;
    padding: 14px;
    gap: 11px;
    border-radius: 8px;
    &:disabled {
      cursor: default;
    }
  }
  .symbol {
    display: grid;
    place-items: center;
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    color: var(--el-color-primary);
    background: color-mix(in srgb, var(--el-color-primary) 11%, transparent);
  }
  .info {
    display: grid;
    flex: 1;
    gap: 5px;
    min-width: 0;
  }
  .title,
  .details {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    font-size: 15px;
    font-weight: 600;
    color: var(--text-primary);
  }
  .details,
  .opened {
    font-size: 12px;
  }
  .opened {
    color: var(--el-color-primary);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 9px;
    button {
      height: 28px;
      border-radius: 5px;
      padding: 0 8px;
      &:hover {
        color: var(--el-color-primary);
        background: color-mix(
          in srgb,
          var(--el-color-primary) 10%,
          transparent
        );
      }
    }
    .preview {
      color: var(--el-color-primary);
    }
    .repair {
      color: var(--el-color-warning);
    }
    .external {
      margin-left: auto;
    }
  }
  &.grid {
    flex-direction: column;
    align-items: stretch;
    .open-project {
      padding: 18px 14px;
    }
    .actions {
      border-top: 1px solid var(--border-color);
      padding: 6px 8px;
    }
  }
}
@container (max-width: 540px) {
  .list.canvas-project-card {
    .preview,
    .actions button span {
      display: none;
    }
    .opened {
      font-size: 0;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--el-color-primary);
    }
    .open-project {
      padding: 10px;
    }
  }
}
</style>
