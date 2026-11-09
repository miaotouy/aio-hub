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
  useCookieCatalog,
  useCookieMutation,
  reloadCookieOperation,
} from "../../composables/useCookieProfiles";
import CookieOperationStatus from "../cookie/CookieOperationStatus.vue";

import { Cookie, ShieldCheck, ShieldOff } from "lucide-vue-next";
import { useWebDistilleryStore } from "../../stores/store";
import { cookieProfileStore } from "../../core/cookie-profile-store";
import { iframeBridge } from "../../core/iframe-bridge";

const store = useWebDistilleryStore();

const currentUrl = computed(() => store.url);
const {
  profiles: matchedProfiles,
  loading: isLoading,
  error: loadError,
  refresh: refreshProfiles,
} = useCookieCatalog(() => currentUrl.value);
let switchingUrl = "";
const operations = useCookieMutation(async () => {
  await refreshProfiles();
  if (switchingUrl !== currentUrl.value) return;
  await iframeBridge.syncActiveCookiesToProxy(currentUrl.value);
  if (store.isWebviewCreated)
    await iframeBridge.evalScript("location.reload()");
});
const { pending, busy, error, retry } = operations;
const reload = () => reloadCookieOperation(operations, refreshProfiles);
async function handleToggle(profileId: string) {
  if (busy.value || pending.value) return;
  const profile = matchedProfiles.value.find((p) => p.id === profileId);
  if (!profile) return;
  switchingUrl = currentUrl.value;
  await operations.run(
    cookieProfileStore.activationCommand(profile, !profile.isActive)
  );
}
</script>

<template>
  <div
    v-if="matchedProfiles.length > 0 || error || loadError"
    class="identity-panel"
  >
    <CookieOperationStatus
      :error="error || loadError"
      :pending="!!pending"
      :busy="busy"
      @retry="retry"
      @reload="reload"
    />
    <div class="panel-header">
      <Cookie :size="12" class="header-icon" />
      <span class="header-title">身份卡片</span>
    </div>
    <div class="profile-list">
      <button
        v-for="profile in matchedProfiles"
        :key="profile.id"
        :disabled="busy || !!pending || isLoading"
        class="profile-item"
        :class="{ active: profile.isActive }"
        :title="profile.isActive ? '点击停用' : '点击激活'"
        @click="handleToggle(profile.id)"
      >
        <component
          :is="profile.isActive ? ShieldCheck : ShieldOff"
          :size="12"
          class="profile-icon"
        />
        <span class="profile-name">{{ profile.name }}</span>
        <span v-if="profile.isActive" class="active-badge">已激活</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.identity-panel {
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.panel-header {
  display: flex;
  align-items: center;
  gap: 5px;
}

.header-icon {
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.header-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.profile-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.profile-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 4px;
  border: var(--border-width) solid var(--border-color);
  background: transparent;
  cursor: pointer;
  font-size: 12px;
  color: var(--el-text-color-regular);
  transition: all 0.15s;
  text-align: left;
  width: 100%;
}

.profile-item:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.08)
  );
  border-color: var(--el-color-primary-light-5);
}

.profile-item.active {
  border-color: var(--el-color-primary);
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.1)
  );
}

.profile-icon {
  flex-shrink: 0;
  color: var(--el-text-color-placeholder);
}

.profile-item.active .profile-icon {
  color: var(--el-color-primary);
}

.profile-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.active-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 3px;
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.15)
  );
  color: var(--el-color-primary);
  font-weight: 600;
  flex-shrink: 0;
}
</style>
