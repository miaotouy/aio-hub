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
import { ref, watch, onUnmounted } from "vue";
import { usePageActivity } from "@/composables/usePageActivity";
import { invoke } from "@/platform/native/core";
import InteractiveToolbar from "./InteractiveToolbar.vue";
import PageInfoBar from "./PageInfoBar.vue";
import BrowserViewport from "./BrowserViewport.vue";
import ToolPanel from "./ToolPanel.vue";
import PickerStatusBar from "./PickerStatusBar.vue";
import RecipeMetaDrawer from "./RecipeMetaDrawer.vue";
import CookieLab from "../cookie/CookieLab.vue";
import ApiSniffer from "../sniffer/ApiSniffer.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useWebDistilleryStore } from "../../stores/store";
import { iframeBridge } from "../../core/iframe-bridge";
import { cookieProfileStore } from "../../core/cookie-profile-store";
import {
  useCookieCatalog,
  useCookieMutation,
  reloadCookieOperation,
} from "../../composables/useCookieProfiles";
import CookieOperationStatus from "../cookie/CookieOperationStatus.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";

import { customMessage } from "@/utils/customMessage";

const store = useWebDistilleryStore();
const active = usePageActivity();
let revision = 0;
let syncTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  active,
  () => {
    revision++;
    clearTimeout(syncTimer);
    store.setLoading(false);
  },
  { flush: "sync" }
);
const errorHandler = createModuleErrorHandler(
  "web-distillery/interactive-workbench"
);

const viewportRef = ref<InstanceType<typeof BrowserViewport> | null>(null);
const metaDrawerVisible = ref(false);
const cookieDialogVisible = ref(false);
const apiDialogVisible = ref(false);

// 追踪代理层 Cookie Jar 是否有过内容（用于检测登录成功）
let lastKnownCookies: string | null = null;
let unsubNavigation: (() => void) | null = null;

/**
 * 从 iframe 中采集 localStorage 快照（静默，失败返回 undefined）
 */
async function captureLocalStorage(): Promise<
  Record<string, string> | undefined
> {
  if (!store.isWebviewCreated) return undefined;
  try {
    return await iframeBridge.getLocalStorage();
  } catch {
    // 超时或 iframe 不可用时静默跳过
    return undefined;
  }
}

const capturingIdentity = ref(false);
const { refresh: refreshIdentities, error: identityReadError } =
  useCookieCatalog(() => store.url);
let captureTarget: {
  url: string;
  revision: number;
  cookies: string;
  manual: boolean;
  pageUrl: string;
  targetUrl: string;
} | null = null;
const identityOperations = useCookieMutation(async (command) => {
  const target = captureTarget;
  if (
    target &&
    active.value &&
    target.revision === revision &&
    target.url === store.url &&
    target.pageUrl === store.currentPageUrl
  ) {
    lastKnownCookies = target.cookies;
    await iframeBridge.syncActiveCookiesToProxy(target.targetUrl);
    if (
      target.manual ||
      (command.type === "save" && command.expectedRevision === null)
    )
      customMessage.success("身份数据已保存");
  }
});
const {
  pending: identityPending,
  busy: identityBusy,
  error: identityError,
  retry: retryIdentity,
} = identityOperations;
const reloadIdentity = () =>
  reloadCookieOperation(identityOperations, refreshIdentities);
async function persistCapturedIdentity(
  cookies: string,
  url: string,
  storage: Record<string, string> | undefined,
  request: number,
  manual: boolean,
  pageUrl: string,
  targetUrl = url
) {
  const prepared = await cookieProfileStore.captureCommand(
    cookies,
    targetUrl,
    storage
  );
  if (
    !active.value ||
    request !== revision ||
    url !== store.url ||
    pageUrl !== store.currentPageUrl
  )
    return;
  captureTarget = {
    url,
    revision: request,
    cookies,
    manual,
    pageUrl,
    targetUrl,
  };
  await identityOperations.run(prepared.command, prepared.activate);
}
async function syncProxyCookiesToProfile() {
  if (
    !active.value ||
    !store.isWebviewCreated ||
    capturingIdentity.value ||
    identityBusy.value ||
    identityPending.value
  )
    return;
  const request = revision,
    url = store.url,
    pageUrl = store.currentPageUrl;
  const current = () =>
    active.value &&
    request === revision &&
    url === store.url &&
    pageUrl === store.currentPageUrl;
  capturingIdentity.value = true;
  try {
    const cookies = await invoke<string | null>("distillery_get_proxy_cookies");
    if (!current() || !cookies || cookies === lastKnownCookies || !url) return;
    const storage = await captureLocalStorage();
    if (current())
      await persistCapturedIdentity(
        cookies,
        url,
        storage,
        request,
        false,
        pageUrl,
        pageUrl || url
      );
  } catch (cause) {
    errorHandler.handle(cause, { showToUser: false });
  } finally {
    capturingIdentity.value = false;
  }
}

// 注册导航变化监听
function setupNavigationListener() {
  if (unsubNavigation) unsubNavigation();
  unsubNavigation = iframeBridge.onNavigationChange((url, title) => {
    if (!active.value || store.activeTab !== "interactive") return;
    clearTimeout(syncTimer);
    // 更新当前页面信息到 store
    store.setCurrentPage(url, title);
    // 页面导航发生变化，可能是登录成功后的跳转
    // 延迟执行以确保代理层已处理完所有 Set-Cookie 响应
    syncTimer = setTimeout(syncProxyCookiesToProfile, 500);
  });
}

const handleLoadUrl = async (url: string) => {
  if (!active.value || store.isLoading) return;
  const request = ++revision;
  const current = () => active.value && request === revision;
  const container = viewportRef.value?.containerRef;
  if (!container) {
    customMessage.error("浏览器视口未就绪");
    return;
  }

  store.setLoading(true);
  try {
    store.setUrl(url);

    // 代理初始化与身份同步由 bridge 统一处理。
    await iframeBridge.create({
      url,
      container,
      hidden: false,
    });
    if (!current()) return;
    store.initRecipeDraft();

    // 设置导航监听：自动检测登录成功并同步 cookies
    lastKnownCookies = null; // 重置追踪状态
    setupNavigationListener();
  } catch (err) {
    if (current()) errorHandler.error(err, "网页加载失败");
  } finally {
    if (current()) store.setLoading(false);
  }
};

/** Capture is prepared once; retries keep the same identity and accepted payload. */
const handleSaveCookies = async () => {
  if (
    !active.value ||
    capturingIdentity.value ||
    identityBusy.value ||
    identityPending.value
  )
    return;
  if (!store.isWebviewCreated) {
    customMessage.warning("请先打开一个页面");
    return;
  }
  const request = revision,
    url = store.url,
    pageUrl = store.currentPageUrl;
  const current = () =>
    active.value &&
    request === revision &&
    url === store.url &&
    pageUrl === store.currentPageUrl;
  capturingIdentity.value = true;
  try {
    await iframeBridge.getCookies();
    const [result, storage] = await Promise.all([
      iframeBridge.waitForCookiesExtracted(5000),
      captureLocalStorage(),
    ]);
    if (!current()) return;
    const proxyCookies = await invoke<string | null>(
      "distillery_get_proxy_cookies"
    );
    if (!current()) return;
    const cookies = result.cookies || proxyCookies || "";
    if (!cookies && !Object.keys(storage ?? {}).length) {
      customMessage.info("当前页面没有可保存的身份数据");
      return;
    }
    await persistCapturedIdentity(
      cookies,
      url,
      storage,
      request,
      true,
      pageUrl,
      result.url || pageUrl || url
    );
  } catch (cause) {
    if (current()) errorHandler.error(cause, "保存身份数据失败");
  } finally {
    capturingIdentity.value = false;
  }
};

const handleSave = () => {
  metaDrawerVisible.value = true;
};

const openCookieLab = () => {
  cookieDialogVisible.value = true;
};

const openApiSniffer = () => {
  apiDialogVisible.value = true;
};

onUnmounted(async () => {
  clearTimeout(syncTimer);
  if (unsubNavigation) {
    unsubNavigation();
    unsubNavigation = null;
  }
  await iframeBridge.destroy().catch(() => {});
});
</script>

<template>
  <div class="interactive-workbench">
    <!-- 顶部工具栏 -->
    <InteractiveToolbar
      :saving-identity="capturingIdentity || identityBusy || !!identityPending"
      @save="handleSave"
      @open-cookie="openCookieLab"
      @open-api="openApiSniffer"
      @load-url="handleLoadUrl"
      @save-cookies="handleSaveCookies"
    />

    <CookieOperationStatus
      :error="identityError || identityReadError"
      :pending="!!identityPending"
      :busy="identityBusy"
      @retry="retryIdentity"
      @reload="reloadIdentity"
    />
    <div class="workbench-body">
      <!-- 左侧主区域：页面信息 + 浏览器视口 + 状态栏 -->
      <div class="main-viewport-container">
        <PageInfoBar />
        <BrowserViewport ref="viewportRef" />
        <PickerStatusBar />
      </div>

      <!-- 右侧工具面板 -->
      <ToolPanel />
    </div>

    <!-- 配方元信息编辑抽屉 -->
    <RecipeMetaDrawer v-model="metaDrawerVisible" />

    <!-- Cookie 实验室弹窗 -->
    <BaseDialog
      v-model="cookieDialogVisible"
      title="身份卡片 (Cookie Lab)"
      width="900px"
      height="70vh"
    >
      <CookieLab />
    </BaseDialog>

    <!-- API 嗅探弹窗 -->
    <BaseDialog
      v-model="apiDialogVisible"
      title="API 嗅探 (API Sniffer)"
      width="1000px"
      height="80vh"
    >
      <ApiSniffer />
    </BaseDialog>
  </div>
</template>

<style scoped>
.interactive-workbench {
  width: 100%;
  height: 100%;
  background-color: var(--container-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.workbench-body {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.main-viewport-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 50%;
  border-right: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
}
</style>
