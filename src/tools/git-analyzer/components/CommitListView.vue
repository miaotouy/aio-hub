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

<template>
  <div class="commits-container" v-loading="loading">
    <div class="commit-list" v-if="filteredCommits.length > 0">
      <el-timeline>
        <el-timeline-item
          v-for="commit in paginatedCommits"
          :key="commit.hash"
          :timestamp="formatDate(commit.date)"
          placement="top"
        >
          <InfoCard @click="$emit('select-commit', commit)" class="commit-card">
            <div class="commit-header">
              <span class="commit-sequence"
                >#{{ getOriginalIndex(commit) }}</span
              >
              <el-tag size="small">
                {{ commit.hash.substring(0, 7) }}
              </el-tag>
              <!-- 分支数 <= 2 时直接显示，无需 popover -->
              <span
                v-if="
                  commit.branches &&
                  commit.branches.length > 0 &&
                  commit.branches.length <= 2
                "
                style="display: inline-flex; gap: 4px; align-items: center"
              >
                <el-tag
                  v-for="branch in commit.branches"
                  :key="branch"
                  type="success"
                  size="small"
                >
                  {{ branch }}
                </el-tag>
              </span>
              <!-- 分支数 > 2 时使用 popover 显示完整列表 -->
              <el-popover
                :persistent="false"
                v-else-if="commit.branches && commit.branches.length > 2"
                placement="top"
                :show-arrow="false"
                :width="'auto'"
                :show-after="300"
              >
                <template #reference>
                  <span
                    style="display: inline-flex; gap: 4px; align-items: center"
                  >
                    <el-tag
                      v-for="branch in commit.branches.slice(0, 2)"
                      :key="branch"
                      type="success"
                      size="small"
                    >
                      {{ branch }}
                    </el-tag>
                    <el-tag type="info" size="small">
                      <GitBranch :size="14" style="margin-right: 4px" />
                      +{{ commit.branches.length - 2 }}
                    </el-tag>
                  </span>
                </template>
                <div
                  style="
                    display: flex;
                    flex-wrap: wrap;
                    gap: 4px;
                    max-width: 400px;
                  "
                >
                  <el-tag
                    v-for="branch in commit.branches"
                    :key="branch"
                    type="success"
                  >
                    {{ branch }}
                  </el-tag>
                </div>
              </el-popover>
              <el-popover
                :persistent="false"
                v-if="commit.tags && commit.tags.length > 0"
                placement="top"
                :show-after="300"
              >
                <template #reference>
                  <el-tag type="warning" size="small">
                    <el-icon>
                      <PriceTag />
                    </el-icon>
                    {{ commit.tags.length }}
                  </el-tag>
                </template>
                <div>
                  <el-tag
                    v-for="tag in commit.tags"
                    :key="tag"
                    style="margin: 2px"
                  >
                    {{ tag }}
                  </el-tag>
                </div>
              </el-popover>
              <span class="commit-author">{{ commit.author }}</span>
              <el-dropdown
                :persistent="false"
                trigger="click"
                @click.stop
                class="commit-menu-dropdown"
              >
                <el-button
                  size="small"
                  circle
                  :icon="MoreFilled"
                  @click.stop
                  class="commit-menu-btn"
                />
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item @click="setAsRangeStart(commit)">
                      <el-icon><Top /></el-icon>
                      设为起始位置
                    </el-dropdown-item>
                    <el-dropdown-item @click="setAsRangeEnd(commit)">
                      <el-icon><Bottom /></el-icon>
                      设为结束位置
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
            <div class="commit-message">{{ commit.message }}</div>
            <div class="commit-stats" v-if="commit.stats">
              <el-space size="small">
                <span class="stat-item additions"
                  >+{{ commit.stats.additions }}</span
                >
                <span class="stat-item deletions"
                  >-{{ commit.stats.deletions }}</span
                >
                <span class="stat-item files"
                  >{{ commit.stats.files }} 文件</span
                >
              </el-space>
            </div>
          </InfoCard>
        </el-timeline-item>
      </el-timeline>

      <el-pagination
        v-model:current-page="currentPage"
        :page-size="pageSize"
        :total="filteredCommits.length"
        layout="prev, pager, next"
        style="margin-top: 20px; justify-content: center"
      />
    </div>

    <el-empty v-else description="暂无提交记录" />
  </div>
</template>

<script setup lang="ts">
import { PriceTag, MoreFilled, Top, Bottom } from "@element-plus/icons-vue";
import { GitBranch } from "lucide-vue-next";
import InfoCard from "@/components/common/InfoCard.vue";
import { customMessage } from "@/utils/customMessage";
import type { GitCommit } from "../types";

interface Props {
  loading: boolean;
  commits: GitCommit[];
  filteredCommits: GitCommit[];
  paginatedCommits: GitCommit[];
  currentPage: number;
  pageSize: number;
}

const props = defineProps<Props>();

const currentPage = defineModel<number>("currentPage", { required: true });

const emit = defineEmits<{
  "select-commit": [commit: GitCommit];
  "set-range-start": [index: number];
  "set-range-end": [index: number];
}>();

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 获取提交在原始列表中的索引（从1开始）
function getOriginalIndex(commit: GitCommit): number {
  const index = props.commits.findIndex((c) => c.hash === commit.hash);
  return index !== -1 ? index + 1 : 0;
}

// 设置为范围起始位置（序号从 1 开始）
function setAsRangeStart(commit: GitCommit) {
  const index = props.commits.findIndex((c) => c.hash === commit.hash);
  if (index !== -1) {
    emit("set-range-start", index + 1);
    customMessage.success(`已设置 #${index + 1} 为起始位置`);
  }
}

// 设置为范围结束位置（序号从 1 开始）
function setAsRangeEnd(commit: GitCommit) {
  const index = props.commits.findIndex((c) => c.hash === commit.hash);
  if (index !== -1) {
    emit("set-range-end", index + 1);
    customMessage.success(`已设置 #${index + 1} 为结束位置`);
  }
}
</script>

<style scoped>
.commits-container {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}

.commit-list {
  padding: 10px;
}

.commit-card {
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  background: var(--container-bg) !important;
}

.commit-card:hover {
  border-color: var(--el-color-primary);
}

:deep(.info-card) {
  background: var(--container-bg) !important;
  border-color: var(--border-color-light);
}

:deep(.el-card__header) {
  background: var(--card-bg);
  border-bottom-color: var(--border-color-light);
}

.commit-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  position: relative;
}

.commit-menu-dropdown {
  margin-left: auto;
}

.commit-menu-btn {
  opacity: 0;
  transition: opacity 0.2s;
}

.commit-card:hover .commit-menu-btn {
  opacity: 1;
}

.commit-sequence {
  font-weight: bold;
  font-size: 14px;
  color: var(--el-color-primary);
}

.commit-author {
  color: var(--text-color-light);
  font-size: 12px;
}

.commit-message {
  font-size: 14px;
  color: var(--text-color);
  margin-bottom: 4px;
}

.commit-stats {
  font-size: 12px;
}

.stat-item {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--card-bg);
  border: 1px solid var(--border-color-light);
}

.additions {
  color: #67c23a;
}

.deletions {
  color: var(--error-color);
}

.files {
  color: var(--text-color-light);
}
</style>
