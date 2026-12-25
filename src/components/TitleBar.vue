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
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { getCurrentWindow } from "@/platform/native/window";
import {
  saveWindowConfig as saveWindowConfigToStorage,
  closeDetachedWindow,
} from "@/platform";
import {
  Minus,
  CopyDocument,
  Close,
  House,
  Setting,
  Sunny,
  Moon,
  User,
  Menu as MenuIcon,
} from "@element-plus/icons-vue";
import { useRoute, useRouter } from "vue-router";
import { useToolsStore } from "@/stores/tools";
import iconBlack from "../assets/aio-icon-black.svg";
import iconWhite from "../assets/aio-icon-white.svg";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { platform } from "@/platform/native/os";
import {
  UserRoundPlus,
  CornerDownLeft,
  Download,
  LocateFixed,
  Puzzle,
} from "lucide-vue-next";
import { useTheme } from "../composables/useTheme";
import { useThemeAppearance } from "@/composables/useThemeAppearance";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useDownloadStore } from "@/stores/downloadStore";
import SystemThemeIcon from "./icons/SystemThemeIcon.vue";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import Avatar from "@/components/common/Avatar.vue";
import SidebarMenu from "@/components/SidebarMenu.vue";
import NotificationBell from "@/components/notification/NotificationBell.vue";
import DownloadManager from "@/components/DownloadManager.vue";
import { useDebounceFn } from "@vueuse/core";
import {
  useResolvedProfileAvatar,
  resolveProfileAvatarPath,
} from "@/tools/user-profile-manager/utils/profileAssetUtils";
import BackgroundTaskCenterHost from "@/tools/sub-agent/components/BackgroundTaskCenterHost.vue";
import { useTitleBarTarget } from "@/composables/useTitleBarSlot";
import LazyPanelHost from "@/components/common/LazyPanelHost.vue";
import { useBackgroundTaskCenter } from "@/tools/sub-agent/composables/useBackgroundTaskCenter";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import BackgroundTaskAgentAvatar from "@/tools/sub-agent/components/BackgroundTaskAgentAvatar.vue";
import { useChatPanelActions } from "@/tools/sub-agent/composables/useChatPanelActions";
import { type BackgroundTaskSnapshot } from "@/services/background-tasks/types";
import { formatRelativeTime } from "@/utils/time";
import {
  getOriginDisplayName,
  getTaskStatePresentation,
  getTaskSummary,
  getTaskDispatchAnchorId,
  isActiveTaskState,
  type BackgroundTaskTone,
} from "@/tools/sub-agent/components/backgroundTaskPresentation";

const loadProfileCreator = () =>
  import("@/tools/user-profile-manager/components/user-profile/CreateUserProfileDialog.vue");
const showProfileCreator = ref(false);
const moduleSlot = useTitleBarTarget();
const loadProfileManager = () =>
  import("@/tools/user-profile-manager/components/UserProfileManagerDialog.vue");

// 接收可选的标题和图标 prop（用于分离窗口）
const props = defineProps<{
  sharedBackground?: boolean;
  shellClass?: string;
  title?: string;
  icon?: any; // Vue 组件类型
}>();

// 创建模块日志记录器
const logger = createModuleLogger("TitleBar");
const errorHandler = createModuleErrorHandler("TitleBar");

const router = useRouter();
const toolsStore = useToolsStore();
const { currentTheme, applyTheme, isDark } = useTheme();
const appSettingsStore = useAppSettingsStore();
const { appearanceSettings } = useThemeAppearance();
const userProfileStore = useUserProfileStore();
const detachedManager = useDetachedManager();
const downloadStore = useDownloadStore();

// 解析当前选中的全局用户档案头像
const globalProfileAvatarSrc = useResolvedProfileAvatar(
  computed(() => userProfileStore.globalProfile)
);

const appWindow = getCurrentWindow();
const isMaximized = ref(false);
const isMainWindow = ref(false); // 判断是否为主窗口
const isMacOS = ref(false); // 判断是否为 macOS
const route = useRoute();
const settings = computed(() => appSettingsStore.settings);
const showProfileManagerDialog = ref(false);
const drawerVisible = ref(false);
const dropdownRef = ref<any>(null);
const downloadButtonAnimating = ref(false);
const routesWithPageIcon = new Set([
  "/extensions",
  "/regex-manage",
  "/settings",
]);

// 用于区分手动和自动的最大化状态变更
const isManualMaximizeChange = ref(false);

// 存储清理函数（在 setup 顶层定义，以便在 onUnmounted 中使用）
const cleanupFunctions = ref<(() => void)[]>([]);

// 获取当前页面的工具配置
const currentTool = computed(() => {
  // 优先从 toolsStore 中查找（包括动态加载的插件）
  const tool = toolsStore.tools.find((tool) => tool.path === route.path);
  if (tool) {
    return {
      name: tool.name,
      icon: tool.icon,
    };
  }

  // 特殊页面处理
  if (route.path === "/") {
    return {
      name: "AIO Hub",
      icon: House,
    };
  } else if (route.path === "/extensions") {
    return {
      name: "插件管理",
      icon: Puzzle,
    };
  } else if (route.path === "/settings") {
    return {
      name: "设置",
      icon: Setting,
    };
  }

  return {
    name: "AIO Hub",
    icon: House,
  };
});

// 获取当前页面的工具名称
// 优先使用传入的 title prop（用于分离窗口），否则从路由推断
const currentToolName = computed(() => props.title || currentTool.value.name);
// 获取当前页面的图标组件
// 优先使用传入的 icon prop（用于分离窗口），否则从路由推断
const currentIcon = computed(() => props.icon || currentTool.value.icon);

// 判断是否使用默认图标（主页和无匹配时显示默认图标）
// 如果传入了 icon prop，则不使用默认图标
const useDefaultIcon = computed(() => {
  if (props.icon) return false;
  if (routesWithPageIcon.has(route.path)) return false;
  return (
    route.path === "/" ||
    !toolsStore.tools.find((tool) => tool.path === route.path)
  );
});

const logoSrc = computed(() => (isDark.value ? iconWhite : iconBlack));

// ==================== 后台任务活动胶囊 ====================
const { focusTaskInCenter, openTaskCenter } = useBackgroundTaskCenter();
const chatStore = useLlmChatStore();
const { openTaskPanel } = useChatPanelActions();

/** 活动（非终态）任务快照；整体替换，避免深层响应式开销 */
const activeTasks = shallowRef<BackgroundTaskSnapshot[]>([]);

/** 标题栏胶囊最多展示的 Mini 列表条数 */
const CAPSULE_TASK_LIMIT = 5;

function refreshActiveTasks(): void {
  activeTasks.value = subAgentTasks
    .listTasks()
    .filter((task) => isActiveTaskState(task.state));
}

let unsubscribeActiveTasks: (() => void) | undefined;

onMounted(() => {
  refreshActiveTasks();
  unsubscribeActiveTasks = subAgentTasks.subscribe(refreshActiveTasks);
});

onUnmounted(() => {
  unsubscribeActiveTasks?.();
  unsubscribeActiveTasks = undefined;
});

const activeTaskCount = computed(() => activeTasks.value.length);

/** 胶囊本体的最近操作摘要（取最新活动任务） */
const capsuleSummary = computed(() => {
  const task = activeTasks.value[0];
  return task ? getTaskSummary(task) : "";
});

/** 胶囊 Mini 列表项 */
interface CapsuleTaskItem {
  taskId: string;
  childSessionId: string;
  parentSessionId: string | null;
  agentActorId: string | null;
  agentName: string;
  stateLabel: string;
  tone: BackgroundTaskTone;
  summary: string;
  timeText: string;
}

const capsuleTaskItems = computed<CapsuleTaskItem[]>(() =>
  activeTasks.value.slice(0, CAPSULE_TASK_LIMIT).map((task) => {
    const presentation = getTaskStatePresentation(task.state);
    return {
      taskId: task.taskId,
      childSessionId: task.childSessionId,
      parentSessionId: task.parentSessionId,
      agentActorId: task.targetAgent.actorId ?? null,
      agentName: getOriginDisplayName(task.targetAgent),
      stateLabel: presentation.label,
      tone: presentation.tone,
      summary: getTaskSummary(task),
      timeText: formatRelativeTime(task.updatedAt),
    };
  })
);

/** 点击胶囊列表项：优先以伴生视图透视子会话，无子会话时回落到任务中心。 */
function handleCapsuleItemClick(item: CapsuleTaskItem): void {
  if (item.childSessionId) {
    void openTaskPanel({
      taskId: item.taskId,
      childSessionId: item.childSessionId,
      sourceSessionId: item.parentSessionId,
    });
    return;
  }
  focusTaskInCenter(item.taskId);
}

/** 切回派遣发生的主会话，并将对应派遣卡片滚动到可见区域。 */
async function handleLocateDispatchCard(item: CapsuleTaskItem): Promise<void> {
  if (!item.parentSessionId) {
    focusTaskInCenter(item.taskId);
    return;
  }

  try {
    await chatStore.switchSession(item.parentSessionId);
    await nextTick();

    const dispatchCard = document.getElementById(
      getTaskDispatchAnchorId(item.taskId)
    );
    if (!dispatchCard) {
      focusTaskInCenter(item.taskId);
      return;
    }

    dispatchCard.scrollIntoView({ behavior: "smooth", block: "center" });
    dispatchCard.focus({ preventScroll: true });
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "定位派遣卡片失败",
      context: {
        taskId: item.taskId,
        parentSessionId: item.parentSessionId,
      },
    });
  }
}

// 检查窗口是否最大化
const checkMaximized = async () => {
  const previousState = isMaximized.value;
  const currentState = await appWindow.isMaximized();

  // 如果状态发生变化，记录日志
  if (previousState !== currentState) {
    const changeType = isManualMaximizeChange.value
      ? "[手动操作]"
      : "[自动变更]";
    const windowLabel = appWindow.label;

    logger.debug("窗口最大化状态变化", {
      window: windowLabel,
      timestamp: new Date().toLocaleString(),
      from: previousState,
      to: currentState,
      type: changeType,
      stackTrace: new Error().stack,
    });

    console.log(
      `[${new Date().toLocaleString()}] ${changeType} 窗口 ${windowLabel} 最大化状态变化: ${previousState} -> ${currentState}`
    );
  }

  isMaximized.value = currentState;

  // 重置手动操作标志
  isManualMaximizeChange.value = false;
};

// 保存窗口配置（带防抖）
const saveWindowConfig = useDebounceFn(async () => {
  const windowLabel = appWindow.label;

  try {
    await saveWindowConfigToStorage(windowLabel);
    logger.debug(`窗口配置已保存: ${windowLabel}`);
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "保存窗口配置失败",
      showToUser: false,
    });
  }
}, 500); // 500ms 防抖

// 监听窗口大小变化
onMounted(async () => {
  // 判断是否为主窗口
  isMainWindow.value = appWindow.label === "main";

  // 检测操作系统
  const currentPlatform = platform();
  isMacOS.value = currentPlatform === "macos";

  checkMaximized();

  // 监听窗口移动事件
  const unlistenMoved = await appWindow.onMoved(() => {
    saveWindowConfig();
  });

  // 监听窗口resize事件
  const unlistenResized = await appWindow.onResized(() => {
    checkMaximized();
    saveWindowConfig();
  });

  // 将清理函数存储到 ref 中
  cleanupFunctions.value.push(unlistenMoved, unlistenResized);
});

// 在 setup 顶层注册 onUnmounted（必须在同步执行期间调用）
onUnmounted(() => {
  // 清理所有监听器
  cleanupFunctions.value.forEach((cleanup) => cleanup());
});

// 窗口控制函数
const minimizeWindow = () => {
  appWindow.minimize();
};

const toggleMaximize = async () => {
  // 标记为手动操作
  isManualMaximizeChange.value = true;

  await appWindow.toggleMaximize();

  // toggleMaximize 会触发 onResized 事件，进而调用 checkMaximized
  // 所以这里不需要再次设置 isMaximized.value
};

const closeWindow = async () => {
  // 如果是主窗口且启用了最小化到托盘，隐藏窗口而不是关闭
  if (isMainWindow.value && settings.value?.minimizeToTray) {
    await appWindow.hide();
  } else {
    // 子窗口或未启用最小化到托盘时直接关闭
    await appWindow.close();
  }
};

const isTitleBarInteractiveTarget = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;

  return Boolean(
    target.closest(
      [
        "button",
        "a",
        "input",
        "textarea",
        "select",
        "[role='button']",
        ".control-btn",
        ".right-controls",
        ".module-slot > *",
        ".menu-dropdown",
        ".el-dropdown",
        ".el-popper",
      ].join(",")
    )
  );
};

const startTitleBarDrag = async (event: MouseEvent) => {
  if (event.button !== 0 || event.detail > 1) return;
  if (isTitleBarInteractiveTarget(event.target)) return;

  try {
    await appWindow.startDragging();
  } catch (error) {
    logger.debug("启动窗口拖拽失败", {
      error,
      window: appWindow.label,
    });
  }
};

const handleTitleBarDoubleClick = async (event: MouseEvent) => {
  if (event.button !== 0) return;
  if (isTitleBarInteractiveTarget(event.target)) return;
  if (isMacOS.value) return;

  await toggleMaximize();
};

// 导航到设置页面
const goToSettings = () => {
  router.push("/settings");
};

// 重新附着到主窗口（关闭当前分离窗口）
const handleReattach = async () => {
  try {
    logger.info("请求重新附着到主窗口");
    // 使用统一的关闭命令，它会自动处理重新附着事件
    await closeDetachedWindow(appWindow.label);
  } catch (error) {
    errorHandler.error(error, "重新附着失败");
  }
};

// 获取当前主题图标
const getThemeIcon = computed(() => {
  if (currentTheme.value === "auto") {
    return SystemThemeIcon;
  } else if (currentTheme.value === "light") {
    return Sunny;
  } else {
    return Moon;
  }
});

// 获取主题提示文本
const getThemeTooltip = computed(() => {
  if (currentTheme.value === "auto") {
    return "主题：跟随系统";
  } else if (currentTheme.value === "light") {
    return "主题：浅色";
  } else {
    return "主题：深色";
  }
});

// 主题切换处理
const handleThemeChange = (theme: "auto" | "light" | "dark") => {
  applyTheme(theme);
  appSettingsStore.update({ theme });
};

// 用户档案选择处理
const handleProfileSelect = async (command: string | null | object) => {
  // 如果是对象（可能是事件对象或其他非预期值），直接忽略
  if (typeof command === "object" && command !== null) {
    return;
  }

  // 处理特殊命令
  if (command === "create_profile") {
    showProfileCreator.value = true;
    return;
  }
  if (command === "manage_profiles") {
    openProfileManager();
    return;
  }

  const profileId = command as string | null;
  try {
    await userProfileStore.selectGlobalProfile(profileId);
    if (profileId) userProfileStore.updateLastUsed(profileId);
  } catch (error) {
    errorHandler.error(error, "切换用户档案失败");
  }
};

// 打开档案管理弹窗
const openProfileManager = () => {
  showProfileManagerDialog.value = true;
};

// 获取档案头像路径（用于列表）
const getProfileAvatarSrc = (profile: any) => {
  return resolveProfileAvatarPath(profile);
};

const handleMenuSelect = () => {
  drawerVisible.value = false;
};

const handleDropdownSelect = () => {
  if (dropdownRef.value) {
    dropdownRef.value.handleClose();
  }
};

// 监听下载完成事件
watch(
  () => downloadStore.lastCompletedId,
  (newId) => {
    if (newId) {
      // 触发动画
      downloadButtonAnimating.value = true;
      setTimeout(() => {
        downloadButtonAnimating.value = false;
      }, 1000); // 动画持续时间
    }
  }
);
</script>

<template>
  <Teleport to="body">
    <LazyPanelHost
      :open="showProfileCreator"
      :loader="loadProfileCreator"
      title="新建用户档案"
      v-model:visible="showProfileCreator"
      activate
      @close="showProfileCreator = false"
    />
    <!-- 用户档案管理弹窗 -->
    <LazyPanelHost
      :open="showProfileManagerDialog"
      :loader="loadProfileManager"
      title="管理用户档案"
      v-model:visible="showProfileManagerDialog"
      @close="showProfileManagerDialog = false"
    />

    <!-- 后台任务与子智能体中心：全应用唯一挂载点，由标题栏胶囊 / 聊天区入口共同打开 -->
    <BackgroundTaskCenterHost />

    <!-- 侧边栏抽屉 -->
    <el-drawer
      destroy-on-close
      v-model="drawerVisible"
      direction="ltr"
      :with-header="false"
      size="260px"
      class="sidebar-drawer"
      :class="shellClass"
      :modal-class="'sidebar-drawer-modal'"
    >
      <div class="drawer-content">
        <div class="drawer-header">
          <img :src="logoSrc" alt="Logo" class="sidebar-logo" />
          <h2 class="sidebar-title">AIO Hub</h2>
        </div>
        <div class="drawer-menu-container">
          <SidebarMenu
            :tools-visible="settings?.toolsVisible || {}"
            :is-detached="detachedManager.isDetached"
            @select="handleMenuSelect"
          />
        </div>
      </div>
    </el-drawer>
  </Teleport>

  <div
    class="title-bar"
    :class="[
      shellClass,
      {
        macos: isMacOS,
        'shared-background': props.sharedBackground,
        'has-glass-effect':
          !props.sharedBackground &&
          appearanceSettings?.enableUiEffects &&
          appearanceSettings?.enableUiBlur,
      },
    ]"
    data-tauri-drag-region
    @mousedown="startTitleBarDrag"
    @dblclick="handleTitleBarDoubleClick"
  >
    <div class="title-bar-content">
      <!-- 左侧控制区域 -->
      <div class="left-controls" :class="{ macos: isMacOS }">
        <!-- 品牌标识（仅在主窗口显示） -->
        <div v-if="isMainWindow" class="brand-area" data-tauri-drag-region>
          <img :src="logoSrc" alt="Logo" class="brand-logo" />
          <span class="brand-title">AIO Hub</span>
        </div>

        <!-- 菜单按钮（仅在非 sidebar 模式下显示） -->
        <template
          v-if="
            isMainWindow &&
            settings?.sidebarMode &&
            settings.sidebarMode !== 'sidebar'
          "
        >
          <!-- 下拉菜单模式 -->
          <el-dropdown
            :persistent="false"
            v-if="settings.sidebarMode === 'dropdown'"
            ref="dropdownRef"
            trigger="click"
            placement="bottom-start"
            :popper-class="['sidebar-dropdown-popper', shellClass]"
            class="menu-dropdown"
          >
            <button class="control-btn menu-btn" aria-label="模块导航">
              <el-icon><MenuIcon /></el-icon>
            </button>
            <template #dropdown>
              <div class="dropdown-menu-container">
                <SidebarMenu
                  :tools-visible="settings?.toolsVisible || {}"
                  :is-detached="detachedManager.isDetached"
                  @select="handleDropdownSelect"
                />
              </div>
            </template>
          </el-dropdown>

          <!-- 抽屉模式 -->
          <button
            v-else
            class="control-btn menu-btn"
            aria-label="模块导航"
            style="padding: 0 16px"
            @click="drawerVisible = true"
          >
            <el-icon><MenuIcon /></el-icon>
          </button>
        </template>
      </div>

      <div class="module-space" data-tauri-drag-region>
        <div ref="moduleSlot" class="module-slot" data-tauri-drag-region></div>
        <!-- 中间标题区域 -->
        <div class="title-area" data-tauri-drag-region>
          <!-- 默认图标用于主页，其他页面显示对应工具图标（在主窗口且为主页时隐藏，因为左侧已有 Logo） -->
          <img
            v-if="useDefaultIcon && !(isMainWindow && route.path === '/')"
            :src="logoSrc"
            alt="Logo"
            class="app-logo"
            data-tauri-drag-region
          />
          <!-- 统一的图标容器 -->
          <span v-else-if="!useDefaultIcon" class="icon-wrapper">
            <component :is="currentIcon" />
          </span>
          <span
            v-if="!(isMainWindow && route.path === '/')"
            class="app-title"
            >{{ currentToolName }}</span
          >
        </div>
      </div>
      <!-- 右侧控制区域 -->
      <div class="right-controls">
        <!-- 返回主窗口按钮（仅在分离窗口显示，所有平台通用） -->
        <el-tooltip
          v-if="!isMainWindow"
          content="回归主窗口"
          placement="bottom"
          :show-after="500"
        >
          <button class="control-btn reattach-btn" @click="handleReattach">
            <el-icon><CornerDownLeft /></el-icon>
          </button>
        </el-tooltip>

        <!-- 用户档案选择下拉菜单（仅主窗口显示） -->
        <el-dropdown
          v-if="isMainWindow"
          trigger="hover"
          @command="handleProfileSelect"
          placement="bottom"
        >
          <button
            class="control-btn profile-btn"
            :title="
              userProfileStore.globalProfile
                ? `用户档案: ${userProfileStore.globalProfile.displayName || userProfileStore.globalProfile.name}`
                : '选择用户档案'
            "
          >
            <!-- 如果有选中档案，使用 Avatar（有头像显示头像，无头像显示首字母） -->
            <Avatar
              v-if="userProfileStore.globalProfile"
              :src="globalProfileAvatarSrc || ''"
              :alt="
                userProfileStore.globalProfile.displayName ||
                userProfileStore.globalProfile.name
              "
              :size="20"
              shape="square"
              :radius="4"
            />
            <!-- 完全没有档案时显示 User 图标 -->
            <el-icon v-else><User /></el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                :command="null"
                :class="{ 'is-active': !userProfileStore.globalProfileId }"
              >
                <span>无（不使用）</span>
              </el-dropdown-item>
              <el-dropdown-item
                v-for="profile in userProfileStore.enabledProfiles"
                :key="profile.id"
                :command="profile.id"
                :class="{
                  'is-active': userProfileStore.globalProfileId === profile.id,
                }"
              >
                <!-- 始终使用 Avatar，有头像显示头像，无头像显示首字母 -->
                <Avatar
                  :src="getProfileAvatarSrc(profile) || ''"
                  :alt="profile.displayName || profile.name"
                  :size="20"
                  shape="square"
                  :radius="4"
                  style="margin-right: 8px"
                />
                <span>{{ profile.displayName || profile.name }}</span>
              </el-dropdown-item>
              <el-dropdown-item divided command="create_profile"
                ><el-icon><UserRoundPlus /></el-icon>新建档案</el-dropdown-item
              >
              <el-dropdown-item command="manage_profiles">
                <el-icon><Setting /></el-icon>
                <span>管理用户档案</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <!-- 主题切换下拉菜单（仅主窗口显示） -->
        <el-dropdown
          v-if="isMainWindow"
          trigger="hover"
          @command="handleThemeChange"
          placement="bottom"
        >
          <button class="control-btn theme-btn" :title="getThemeTooltip">
            <el-icon><component :is="getThemeIcon" /></el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                command="auto"
                :class="{ 'is-active': currentTheme === 'auto' }"
              >
                <el-icon><SystemThemeIcon /></el-icon>
                <span>跟随系统</span>
              </el-dropdown-item>
              <el-dropdown-item
                command="light"
                :class="{ 'is-active': currentTheme === 'light' }"
              >
                <el-icon><Sunny /></el-icon>
                <span>浅色</span>
              </el-dropdown-item>
              <el-dropdown-item
                command="dark"
                :class="{ 'is-active': currentTheme === 'dark' }"
              >
                <el-icon><Moon /></el-icon>
                <span>深色</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <!-- 下载管理入口（仅主窗口显示） -->
        <el-popover
          :persistent="false"
          v-if="
            isMainWindow && settings?.download?.showDownloadButtonInTitleBar
          "
          placement="bottom-end"
          :width="350"
          trigger="click"
          popper-class="download-manager-popper"
        >
          <template #reference>
            <button
              class="control-btn download-btn"
              :class="{ 'is-animating': downloadButtonAnimating }"
              title="下载记录"
            >
              <el-icon><Download /></el-icon>
            </button>
          </template>
          <DownloadManager />
        </el-popover>

        <!-- 后台任务活动胶囊（仅主窗口显示，无活动任务时完全隐藏） -->
        <el-popover
          :persistent="false"
          v-if="isMainWindow && activeTaskCount > 0"
          placement="bottom-end"
          :width="320"
          trigger="hover"
          popper-class="background-task-capsule-popper"
          :show-after="300"
        >
          <template #reference>
            <button
              class="task-capsule"
              data-testid="task-center-capsule"
              :title="`后台任务运行中：${activeTaskCount}`"
              @click="openTaskCenter"
            >
              <BackgroundTaskAgentAvatar
                v-if="capsuleTaskItems[0]"
                class="task-capsule-avatar"
                :actor-id="capsuleTaskItems[0].agentActorId"
                :alt="capsuleTaskItems[0].agentName"
                :size="18"
                shape="square"
                :radius="5"
              />
              <span class="task-capsule-dot" />
              <span class="task-capsule-count">
                {{ activeTaskCount > 99 ? "99+" : activeTaskCount }}
              </span>
              <span class="task-capsule-summary">{{ capsuleSummary }}</span>
            </button>
          </template>

          <div class="task-capsule-popover">
            <div class="task-capsule-popover-title">后台任务</div>
            <ul class="task-capsule-list">
              <li
                v-for="item in capsuleTaskItems"
                :key="item.taskId"
                class="task-capsule-item"
                :title="'透视子会话'"
                @click="handleCapsuleItemClick(item)"
              >
                <BackgroundTaskAgentAvatar
                  class="task-capsule-item-avatar"
                  :actor-id="item.agentActorId"
                  :alt="item.agentName"
                  :size="24"
                  shape="square"
                  :radius="5"
                />
                <span
                  class="task-capsule-item-dot"
                  :class="`tone-${item.tone}`"
                />
                <div class="task-capsule-item-body">
                  <div class="task-capsule-item-head">
                    <span class="task-capsule-item-name">
                      {{ item.agentName }}
                    </span>
                    <span class="task-capsule-item-state">
                      {{ item.stateLabel }}
                    </span>
                  </div>
                  <div class="task-capsule-item-summary">
                    {{ item.summary }}
                  </div>
                  <div class="task-capsule-item-time">{{ item.timeText }}</div>
                </div>
                <button
                  type="button"
                  class="task-capsule-locate"
                  :title="'定位原派遣卡片'"
                  aria-label="定位原派遣卡片"
                  @click.stop="handleLocateDispatchCard(item)"
                >
                  <LocateFixed :size="14" />
                </button>
              </li>
            </ul>
            <button class="task-capsule-more" @click="openTaskCenter">
              打开任务中心
            </button>
          </div>
        </el-popover>

        <!-- 消息通知入口（仅主窗口显示） -->
        <NotificationBell v-if="isMainWindow" />

        <!-- 设置按钮（仅主窗口显示） -->
        <template v-if="isMainWindow">
          <el-tooltip content="设置" placement="bottom" :show-after="500">
            <button
              class="control-btn settings-btn"
              aria-label="设置"
              @click="goToSettings"
            >
              <el-icon><Setting /></el-icon>
            </button>
          </el-tooltip>
        </template>

        <!-- 窗口控制按钮（macOS 上隐藏，因为系统提供原生控件） -->
        <template v-if="!isMacOS">
          <el-tooltip content="最小化" placement="bottom" :show-after="500">
            <button
              class="control-btn minimize-btn"
              aria-label="最小化"
              @click="minimizeWindow"
            >
              <el-icon><Minus /></el-icon>
            </button>
          </el-tooltip>

          <el-tooltip
            :content="isMaximized ? '还原' : '最大化'"
            placement="bottom"
            :show-after="500"
          >
            <button
              class="control-btn maximize-btn"
              :aria-label="isMaximized ? '还原' : '最大化'"
              @click="toggleMaximize"
            >
              <el-icon>
                <CopyDocument
                  :style="{
                    transform: isMaximized ? 'rotate(180deg)' : 'none',
                  }"
                />
              </el-icon>
            </button>
          </el-tooltip>

          <el-tooltip
            :content="
              isMainWindow && settings?.minimizeToTray ? '隐藏到托盘' : '关闭'
            "
            placement="bottom"
            :show-after="500"
          >
            <button
              class="control-btn close-btn"
              :aria-label="
                isMainWindow && settings?.minimizeToTray ? '隐藏到托盘' : '关闭'
              "
              @click="closeWindow"
            >
              <el-icon><Close /></el-icon>
            </button>
          </el-tooltip>
        </template>
      </div>
    </div>
  </div>
</template>

<style src="../styles/window-shell.css"></style>
<style scoped>
.title-bar {
  height: var(--titlebar-height);
  background: var(--shell-background, var(--sidebar-bg));
  user-select: none;
  display: flex;
  align-items: center;
  position: relative;
  flex-shrink: 0;
  z-index: var(--z-index-title-bar);
  border-bottom: var(--border-width) solid var(--border-color);
  /* 允许拖动窗口 */
  -webkit-app-region: drag;
}

.title-bar.shared-background {
  background: transparent;
  border-bottom: none;
}

.title-bar.has-glass-effect {
  backdrop-filter: blur(var(--ui-blur));
}

.title-bar-content {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0;
  position: relative;
}

/* 左侧占位区域 */
.left-controls {
  display: flex;
  align-items: center;
  width: auto;
  flex-shrink: 0;
}

.brand-area {
  display: flex;
  align-items: center;
  padding: 0 12px;
  margin-top: 4px;
  height: 100%;
  flex-shrink: 0;
  cursor: default;
  -webkit-app-region: drag;
}

.brand-logo {
  width: 24px;
  height: 24px;
  margin-right: 8px;
  object-fit: contain;
}

.brand-title {
  font-size: 16px;
  font-weight: bold;
  color: var(--sidebar-text);
  white-space: nowrap;
  letter-spacing: 0.5px;
}

/* macOS 上为左侧控制区域添加额外的 padding，避免与原生红绿灯按钮冲突 */
.left-controls.macos {
  padding-left: 70px;
  width: 70px;
}

.module-space {
  flex: 1 1 0;
  min-width: 0;
  padding-inline: min(4vw, 52px);
  height: 100%;
  display: flex;
  align-items: center;
}
.module-slot {
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.module-slot :deep(> *) {
  -webkit-app-region: no-drag;
  min-width: 0;
  max-width: 100%;
}
.module-slot:has(> *) + .title-area {
  display: none;
}
.title-area {
  display: flex;
  align-items: center;
  gap: 8px;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  /* 移除这里的 no-drag，改由内部元素决定 */
}

/* 窄屏适配：当窗口较窄时，取消绝对居中，改为靠左显示 */
@media (max-width: 800px) {
  .module-space {
    position: relative;
  }
  .title-area {
    position: absolute;
    left: 0;
    max-width: 100%;
    transform: none;
    padding-left: 12px;
    overflow: hidden;
  }

  /* 窄屏时隐藏品牌区域，为模块标题腾出空间 */
  .left-controls .brand-area {
    display: none;
  }
}

.app-logo {
  width: 20px;
  height: 20px;
  object-fit: contain;
}

/* 统一的图标容器样式 */
.icon-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 20px;
  color: var(--sidebar-text);
  flex-shrink: 0;
  vertical-align: middle;
}

.icon-wrapper svg,
.icon-wrapper img {
  width: 1em;
  height: 1em;
}
.app-title {
  font-size: 16px;
  color: var(--sidebar-text);
  font-weight: 500;
  white-space: nowrap;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 20px;
  display: flex;
  align-items: center;
  padding-top: 2px;
}

.right-controls {
  display: flex;
  gap: 0;
  flex-shrink: 0;
  /* 禁止拖动，以便点击按钮 */
  -webkit-app-region: no-drag;
}

.control-btn {
  width: 46px;
  height: var(--titlebar-height);
  border: none;
  background: transparent;
  color: var(--sidebar-text);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.2s;
  font-size: 16px;
}

.control-btn:hover {
  background-color: var(--shell-hover, var(--hover-bg));
}

/* ---------- 后台任务活动胶囊 ---------- */
.task-capsule {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  height: 24px;
  margin-right: 6px;
  padding: 0 10px;
  box-sizing: border-box;
  border: var(--border-width) solid var(--border-color);
  border-radius: 999px;
  background-color: var(--card-bg);
  color: var(--sidebar-text);
  cursor: pointer;
  -webkit-app-region: no-drag;
  backdrop-filter: blur(var(--ui-blur));
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.task-capsule:hover {
  border-color: var(--primary-color);
}

.task-capsule-avatar {
  flex-shrink: 0;
}

.task-capsule-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--primary-color);
  animation: task-capsule-pulse 1.4s ease-in-out infinite;
}

.task-capsule-count {
  flex-shrink: 0;
  min-width: 14px;
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.task-capsule-summary {
  min-width: 0;
  font-size: 12px;
  opacity: 0.75;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 胶囊 Mini 列表（el-popover 内容随组件作用域保留 data-v，scoped 生效） */
.task-capsule-popover {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.task-capsule-popover-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-color);
}

.task-capsule-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.task-capsule-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.task-capsule-item:hover {
  background-color: var(--hover-bg, var(--el-fill-color-light));
}

.task-capsule-item-avatar {
  flex-shrink: 0;
}

.task-capsule-item-dot {
  flex-shrink: 0;
  margin-top: 5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--info-color);
}

.task-capsule-item-dot.tone-running {
  background-color: var(--primary-color);
  animation: task-capsule-pulse 1.4s ease-in-out infinite;
}

.task-capsule-item-dot.tone-success {
  background-color: var(--success-color);
}

.task-capsule-item-dot.tone-danger {
  background-color: var(--danger-color);
}

.task-capsule-item-dot.tone-warning {
  background-color: var(--warning-color);
}

.task-capsule-item-dot.tone-info {
  background-color: var(--info-color);
}

.task-capsule-item-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.task-capsule-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.task-capsule-item-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-capsule-item-state {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-color-light);
}

.task-capsule-item-summary,
.task-capsule-item-time {
  min-width: 0;
  font-size: 11px;
  color: var(--text-color-light);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-capsule-item-time {
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

.task-capsule-locate {
  flex-shrink: 0;
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-color-light);
  cursor: pointer;
}

.task-capsule-locate:hover,
.task-capsule-locate:focus-visible {
  background-color: var(--el-fill-color-light);
  color: var(--primary-color);
  outline: none;
}

.task-capsule-more {
  align-self: stretch;
  padding: 6px;
  border: none;
  border-radius: 6px;
  background-color: var(--el-fill-color-light);
  color: var(--primary-color);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.2s;
}

.task-capsule-more:hover {
  background-color: var(--el-fill-color);
}

@keyframes task-capsule-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.4;
    transform: scale(0.7);
  }
}

.download-btn.is-animating {
  animation: download-bounce 0.6s ease-in-out;
  color: var(--el-color-success);
}

@keyframes download-bounce {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-4px);
  }
}

.menu-btn {
  font-size: 16px;
}

.close-btn:hover {
  background-color: #e81123;
  color: white;
}

/* 下拉菜单项样式 */
:deep(.el-dropdown-menu__item) {
  display: flex;
  align-items: center;
  gap: 4px;
}

:deep(.el-dropdown-menu__item.is-active) {
  color: var(--el-color-primary);
  font-weight: 500;
}

:deep(.el-dropdown-menu__item .el-icon) {
  font-size: 16px;
}

/* 修复下拉菜单模式下按钮样式问题 */
.menu-dropdown {
  display: flex;
  align-items: center;
  height: 100%;
}

.menu-dropdown :deep(.el-dropdown-link) {
  display: flex;
  align-items: center;
  height: 100%;
  outline: none;
}

/* 短菜单随内容收紧，长菜单只滚动标签，主页和扩展留在顶部。 */
.dropdown-menu-container {
  display: flex;
  flex-direction: column;
  width: min(240px, calc(100vw - 24px));
  max-height: min(560px, calc(100dvh - var(--titlebar-height) - 32px));
}
.dropdown-menu-container :deep(.sidebar-menu-component) {
  height: auto;
  min-height: 0;
}
:global(.sidebar-dropdown-popper.shell-palette.is-light),
:global(
  .sidebar-dropdown-popper.shell-palette.is-light > .el-popper__arrow::before
),
:global(.sidebar-drawer.shell-palette.el-drawer) {
  background-color: var(--shell-floating);
}

/* 抽屉样式 */
.drawer-content {
  height: 100%;
  display: flex;
  flex-direction: column;
  color: var(--sidebar-text);
}

.drawer-header {
  padding: 20px 20px 30px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.sidebar-logo {
  width: 32px;
  height: 32px;
  margin-right: 12px;
}

.sidebar-title {
  font-size: 24px;
  font-weight: bold;
  margin: 0;
  white-space: nowrap;
  color: var(--sidebar-text);
}

.drawer-menu-container {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
}

/* 覆盖 el-drawer 的默认内边距 */
:global(.sidebar-drawer .el-drawer__body) {
  padding: 0 !important;
  background-color: var(--sidebar-bg);
}
:global(.sidebar-drawer.shell-palette .el-drawer__body) {
  background-color: transparent;
}
</style>
