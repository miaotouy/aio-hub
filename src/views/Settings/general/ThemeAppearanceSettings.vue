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
  <div class="theme-appearance-settings">
    <div class="settings-grid">
      <!-- 左列：壁纸管理 -->
      <InfoCard :class="{ 'glass-card': isGlassEffectActive }">
        <template #header>
          <div class="card-header">
            <span>壁纸管理</span>
            <el-switch v-model="enableWallpaper" />
          </div>
        </template>
        <el-form label-position="top">
          <div style="width: 100%" ref="wallpaperCardRef">
            <div class="wallpaper-preview-wrapper">
              <label class="custom-form-label">壁纸预览</label>
              <!-- 静态模式 -->
              <el-tooltip
                content="点击查看大图"
                placement="bottom"
                :disabled="!currentWallpaper"
                :show-after="300"
              >
                <div
                  v-show="wallpaperMode === 'static'"
                  class="wallpaper-preview"
                  :class="{ 'is-clickable': currentWallpaper }"
                  :style="wallpaperPreviewStyle"
                  @click="showWallpaperPreview"
                >
                  <div v-if="!currentWallpaper" class="empty-state">
                    <el-icon><Picture /></el-icon>
                    <span>无壁纸</span>
                  </div>
                </div>
              </el-tooltip>

              <!-- 轮播模式 -->
              <div v-show="wallpaperMode === 'slideshow'">
                <!-- 预览和缩略图容器 -->
                <div
                  class="wallpaper-preview-container"
                  :class="{ 'wide-layout': isWideLayout }"
                >
                  <el-tooltip
                    content="点击查看大图"
                    placement="bottom"
                    :disabled="!currentWallpaper"
                    :show-after="300"
                  >
                    <div
                      class="wallpaper-preview"
                      :class="{ 'is-clickable': currentWallpaper }"
                      :style="wallpaperPreviewStyle"
                      @click="showWallpaperPreview"
                    >
                      <div v-if="!currentWallpaper" class="empty-state">
                        <el-icon><Picture /></el-icon>
                        <span>无壁纸</span>
                      </div>
                    </div>
                  </el-tooltip>

                  <!-- 缩略图 -->
                  <div
                    v-if="currentWallpaperList.length > 0"
                    class="thumbnail-wrapper"
                  >
                    <div
                      class="thumbnail-container"
                      ref="thumbnailContainerRef"
                    >
                      <div
                        v-for="image in visibleThumbnails"
                        :key="image.path"
                        :class="['thumbnail-item', { active: image.isActive }]"
                        @click="switchToWallpaper(image.originalIndex)"
                        :ref="
                          (el) =>
                            (thumbnailRefs[image.originalIndex] =
                              el as HTMLElement)
                        "
                      >
                        <img
                          :src="image.url"
                          class="thumbnail-image"
                          loading="lazy"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <!-- 轮播控制（现在是分离的） -->
                <div
                  v-if="currentWallpaperList.length > 0"
                  class="slideshow-controls-container"
                >
                  <div class="slideshow-controls">
                    <el-button
                      :icon="RefreshLeft"
                      circle
                      @click="refreshWallpaperList"
                      title="刷新列表"
                    />
                    <el-button
                      :icon="ArrowLeft"
                      circle
                      @click="playPreviousWallpaper"
                      title="上一张"
                    />
                    <el-button
                      :icon="isSlideshowPaused ? VideoPlay : VideoPause"
                      circle
                      @click="toggleSlideshowPlayback"
                      :title="isSlideshowPaused ? '继续播放' : '暂停播放'"
                    />
                    <el-button
                      :icon="ArrowRight"
                      circle
                      @click="playNextWallpaper"
                      title="下一张"
                    />
                    <el-tooltip
                      :content="isShuffleEnabled ? '顺序播放' : '随机播放'"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button
                        :icon="Sort"
                        circle
                        @click="toggleShuffle"
                        :type="isShuffleEnabled ? 'primary' : ''"
                      />
                    </el-tooltip>
                    <el-tooltip
                      content="重新洗牌"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button
                        :icon="MagicStick"
                        circle
                        @click="reshuffle"
                        :disabled="!isShuffleEnabled"
                      />
                    </el-tooltip>
                    <el-tooltip
                      v-if="currentWallpaperPath"
                      content="打开所在目录"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button
                        :icon="FolderOpened"
                        circle
                        aria-label="打开所在目录"
                        @click="revealWallpaper"
                      />
                    </el-tooltip>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 壁纸设置组 -->
          <div class="wallpaper-controls">
            <el-row :gutter="20">
              <el-col :md="12" :span="24">
                <el-form-item label="壁纸模式">
                  <el-radio-group v-model="wallpaperMode">
                    <el-radio-button value="static">静态壁纸</el-radio-button>
                    <el-radio-button value="slideshow"
                      >轮播模式</el-radio-button
                    >
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :md="12" :span="24">
                <el-form-item label="壁纸来源">
                  <el-radio-group v-model="wallpaperSource">
                    <el-radio-button value="builtin">内置壁纸</el-radio-button>
                    <el-radio-button value="custom">自定义</el-radio-button>
                  </el-radio-group>
                </el-form-item>
              </el-col>
            </el-row>

            <el-form-item
              v-if="wallpaperMode === 'slideshow'"
              label="轮播间隔（分钟）"
            >
              <el-input-number
                v-model="wallpaperSlideshowInterval"
                :min="1"
                :max="1440"
                class="full-width"
              />
            </el-form-item>

            <!-- 内置壁纸选择 -->
            <div
              v-if="wallpaperSource === 'builtin'"
              class="builtin-wallpaper-grid"
            >
              <div
                v-for="wp in BUILTIN_WALLPAPERS"
                :key="wp.filename"
                class="builtin-wallpaper-item"
                :class="{ active: currentBuiltinWallpaperName === wp.filename }"
                @click="selectBuiltinWallpaper(wp.filename)"
              >
                <img :src="`/wallpapers/${wp.filename}`" loading="lazy" />
                <div class="wallpaper-name">{{ wp.name }}</div>
              </div>
            </div>

            <el-form-item
              v-if="wallpaperMode === 'static' && wallpaperSource === 'custom'"
              label="图片路径"
            >
              <el-input
                v-model="wallpaperPath"
                placeholder="输入图片路径或选择文件"
              >
                <template #suffix>
                  <el-tooltip
                    content="打开所在目录"
                    placement="top"
                    :show-after="500"
                  >
                    <el-button
                      :icon="FolderOpened"
                      link
                      aria-label="打开所在目录"
                      :disabled="!currentWallpaperPath"
                      @click.stop="revealWallpaper"
                    />
                  </el-tooltip>
                </template>
                <template #append>
                  <el-button @click="selectWallpaper">选择图片</el-button>
                </template>
              </el-input>
            </el-form-item>

            <el-form-item
              v-if="
                wallpaperMode === 'slideshow' && wallpaperSource === 'custom'
              "
              label="目录路径"
            >
              <el-input
                v-model="wallpaperSlideshowPath"
                placeholder="输入目录路径或选择目录"
              >
                <template #append>
                  <el-button @click="selectWallpaperDirectory"
                    >选择目录</el-button
                  >
                </template>
              </el-input>
            </el-form-item>

            <div class="wallpaper-library-actions">
              <el-button @click="wallpaperPickerVisible = true"
                >从资产库选择</el-button
              >
              <el-button
                v-if="
                  wallpaperMode === 'slideshow' && wallpaperSource === 'custom'
                "
                :loading="wallpaperLibraryBusy"
                @click="enableWallpaperLibrary"
                >使用壁纸目录轮播</el-button
              >
              <el-button
                :disabled="wallpaperLibraryBusy"
                @click="showWallpaperDirectory"
                >打开壁纸目录</el-button
              >
            </div>

            <el-form-item label="填充模式">
              <el-radio-group v-model="wallpaperFit">
                <el-radio-button value="cover">覆盖</el-radio-button>
                <el-radio-button value="contain">包含</el-radio-button>
                <el-radio-button value="fill">拉伸</el-radio-button>
                <el-radio-button value="tile">平铺</el-radio-button>
              </el-radio-group>
            </el-form-item>

            <!-- 拼贴模式专属选项 -->
            <div v-if="wallpaperFit === 'tile'" class="tile-options">
              <el-form-item label="拼贴缩放">
                <el-slider
                  v-model="wallpaperTileScale"
                  :min="0.1"
                  :max="3"
                  :step="0.05"
                />
              </el-form-item>
              <el-form-item label="拼贴旋转">
                <el-slider
                  v-model="wallpaperTileRotation"
                  :min="0"
                  :max="360"
                  :step="1"
                />
              </el-form-item>
              <el-row :gutter="20">
                <el-col :span="12">
                  <el-form-item label="水平翻转">
                    <el-switch v-model="wallpaperTileFlipHorizontal" />
                  </el-form-item>
                </el-col>
                <el-col :span="12">
                  <el-form-item label="垂直翻转">
                    <el-switch v-model="wallpaperTileFlipVertical" />
                  </el-form-item>
                </el-col>
              </el-row>
            </div>

            <div class="button-group">
              <el-button @click="confirmClearWallpaper" type="danger" plain
                >清除壁纸</el-button
              >
            </div>
          </div>
        </el-form>
      </InfoCard>

      <!-- 右列：UI 和窗口特效 -->
      <div class="right-column-content">
        <InfoCard :class="{ 'glass-card': isGlassEffectActive }">
          <template #header>
            <div class="card-header">
              <span>界面质感</span>
              <el-switch v-model="enableUiEffects" />
            </div>
          </template>
          <el-form label-position="top" :disabled="!enableUiEffects">
            <el-form-item label="UI 基础不透明度">
              <el-slider
                v-model="uiBaseOpacity"
                :min="0"
                :max="1"
                :step="0.05"
              />
            </el-form-item>

            <el-form-item
              :label="
                '浮层最低不透明度 · ' +
                Math.round(floatingMinOpacity * 100) +
                '%'
              "
            >
              <el-slider
                v-model="floatingMinOpacity"
                :min="0"
                :max="1"
                :step="0.05"
                :format-tooltip="(v: number) => Math.round(v * 100) + '%'"
              />
              <p class="form-item-description">
                弹窗、提示气泡和抽屉的底色至少保持此浓度。设为 0% 时跟随界面。
              </p>
            </el-form-item>
            <el-form-item label="分离窗口不透明度">
              <el-slider
                v-model="detachedUiBaseOpacity"
                :min="0"
                :max="1"
                :step="0.05"
              />
              <p class="form-item-description">
                控制分离出去的独立组件窗口内部元素的透明度，独立于主窗口设置。
              </p>
            </el-form-item>

            <!-- 背景色叠加 -->
            <div class="setting-group-divider">
              <el-divider>
                <div
                  class="divider-content"
                  style="background-color: transparent"
                >
                  <el-switch
                    v-model="backgroundColorOverlayEnabled"
                    size="small"
                  />
                  <span>背景色叠加</span>
                </div>
              </el-divider>
            </div>

            <div
              class="color-overlay-group"
              :class="{ 'is-disabled': !backgroundColorOverlayEnabled }"
            >
              <el-form-item>
                <div style="display: flex; align-items: center; gap: 8px">
                  <el-switch v-model="autoExtractColorFromWallpaper" />
                  <span style="font-size: 14px">自动从壁纸提取颜色</span>
                  <el-tooltip
                    content="启用后，每次切换壁纸时会自动提取主色调并应用到背景色叠加"
                    placement="top"
                    :show-after="300"
                  >
                    <el-icon
                      style="
                        cursor: help;
                        color: var(--el-text-color-secondary);
                      "
                    >
                      <QuestionFilled />
                    </el-icon>
                  </el-tooltip>
                </div>
              </el-form-item>

              <el-row :gutter="20">
                <el-col :span="14">
                  <el-form-item label="叠加颜色">
                    <div class="color-picker-with-input">
                      <el-color-picker
                        :model-value="effectiveOverlayColor"
                        @update:model-value="onOverlayColorChange"
                        :disabled="autoExtractColorFromWallpaper"
                      />
                      <el-input
                        :model-value="effectiveOverlayColor"
                        @update:model-value="onOverlayColorChange"
                        placeholder="颜色值"
                        :disabled="autoExtractColorFromWallpaper"
                      />
                      <el-tooltip
                        content="从屏幕取色 (ESC 取消)"
                        placement="top"
                        :show-after="500"
                      >
                        <el-button
                          :icon="Pipette"
                          circle
                          @click="openEyeDropper"
                        />
                      </el-tooltip>
                      <el-tooltip
                        content="从当前壁纸取色"
                        placement="top"
                        :show-after="500"
                      >
                        <el-button
                          :icon="RefreshCw"
                          circle
                          @click="extractColorFromCurrentWallpaper"
                          :disabled="!currentWallpaper"
                        />
                      </el-tooltip>
                    </div>
                  </el-form-item>
                </el-col>
                <el-col :span="10">
                  <el-form-item label="混合模式">
                    <el-select
                      v-model="backgroundColorOverlayBlendMode"
                      class="full-width"
                    >
                      <el-option
                        v-for="mode in blendModes"
                        :key="mode"
                        :label="mode"
                        :value="mode"
                      />
                    </el-select>
                  </el-form-item>
                </el-col>
              </el-row>
              <el-form-item label="叠加不透明度">
                <el-slider
                  v-model="backgroundColorOverlayOpacity"
                  :min="0"
                  :max="1"
                  :step="0.05"
                />
              </el-form-item>
            </div>

            <!-- 主题色提取 -->
            <div class="setting-group-divider">
              <el-divider>
                <div
                  class="divider-content"
                  style="background-color: transparent"
                >
                  <el-switch
                    v-model="autoExtractThemeColorFromWallpaper"
                    size="small"
                  />
                  <span>主题色提取</span>
                </div>
              </el-divider>
            </div>

            <div
              class="color-overlay-group"
              :class="{ 'is-disabled': !autoExtractThemeColorFromWallpaper }"
            >
              <el-form-item label="提取策略">
                <div class="color-picker-with-input">
                  <el-select
                    v-model="themeColorExtractionStrategy"
                    class="full-width"
                    :disabled="!autoExtractThemeColorFromWallpaper"
                  >
                    <template
                      #prefix
                      v-if="appearanceSettings.wallpaperExtractedThemeColor"
                    >
                      <div
                        class="extracted-color-preview-mini"
                        :style="{
                          backgroundColor:
                            appearanceSettings.wallpaperExtractedThemeColor,
                        }"
                      />
                    </template>
                    <el-option value="muted" label="柔和 (Muted) — 推荐" />
                    <el-option value="vibrant" label="鲜艳 (Vibrant)" />
                    <el-option
                      value="light-vibrant"
                      label="亮部鲜艳 (Light Vibrant)"
                    />
                    <el-option
                      value="dark-vibrant"
                      label="暗部鲜艳 (Dark Vibrant)"
                    />
                  </el-select>
                </div>
                <p class="form-item-description">
                  启用后，切换壁纸时会自动从中提取亮眼的颜色并应用到全局主题色。
                  <span
                    v-if="appearanceSettings.wallpaperExtractedThemeColor"
                    style="font-family: monospace; margin-left: 4px"
                  >
                    (当前:
                    {{ appearanceSettings.wallpaperExtractedThemeColor }})
                  </span>
                </p>
              </el-form-item>
            </div>

            <el-form-item label="壁纸不透明度">
              <el-slider
                v-model="wallpaperOpacity"
                :min="0"
                :max="1"
                :step="0.05"
              />
            </el-form-item>

            <!-- UI 模糊效果 -->
            <div class="setting-group-divider">
              <el-divider>
                <div class="divider-content">
                  <el-switch v-model="enableUiBlur" size="small" />
                  <span style="width: 120px">UI 模糊 (毛玻璃)</span>
                </div>
              </el-divider>
            </div>

            <div class="blur-group" :class="{ 'is-disabled': !enableUiBlur }">
              <el-form-item label="UI 模糊强度 (px)">
                <el-slider
                  v-model="uiBlurIntensity"
                  :min="0"
                  :max="50"
                  :step="1"
                />
              </el-form-item>

              <el-form-item label="聊天消息背景模糊系数">
                <el-slider
                  v-model="chatMessageBlurFactor"
                  :min="0"
                  :max="2"
                  :step="0.1"
                />
                <p class="form-item-description">
                  实际模糊强度为全局 UI 模糊强度乘以该系数；设为 0
                  时消息背景保持透明但不再模糊。
                </p>
              </el-form-item>
            </div>

            <el-divider />

            <el-form-item label="边线不透明度">
              <el-slider
                v-model="borderOpacity"
                :min="0"
                :max="1"
                :step="0.05"
              />
            </el-form-item>

            <el-form-item label="边线宽度 (px)">
              <el-slider v-model="borderWidth" :min="0" :max="5" :step="0.5" />
            </el-form-item>

            <el-form-item label="代码块背景不透明度">
              <el-slider
                v-model="codeBlockOpacity"
                :min="0"
                :max="1"
                :step="0.05"
              />
            </el-form-item>
          </el-form>
        </InfoCard>

        <InfoCard :class="{ 'glass-card': isGlassEffectActive }">
          <template #header>
            <div class="card-header">
              <span>窗口特效 (实验性)</span>
              <el-switch v-model="enableWindowEffects" :disabled="isLinux" />
            </div>
          </template>

          <el-alert
            v-if="isLinux"
            title="Linux 系统暂不支持窗口特效"
            type="warning"
            description="由于兼容性原因（如 WebKitGTK 和显卡驱动冲突导致的白屏），窗口特效在 Linux 上已被暂时禁用。"
            show-icon
            :closable="false"
            style="margin-bottom: 16px"
          />

          <el-form
            label-position="top"
            :disabled="!enableWindowEffects || isLinux"
          >
            <el-form-item label="窗口背景特效">
              <el-select v-model="windowEffect" class="full-width">
                <el-option label="无" value="none" />
                <el-option label="模糊 (Blur)" value="blur" />
                <el-option label="亚克力 (Acrylic)" value="acrylic" />
                <el-option label="云母 (Mica)" value="mica" />
              </el-select>
              <p class="form-item-description">
                效果即时生效。此功能依赖操作系统支持 (Windows 10+, macOS)。
              </p>
            </el-form-item>

            <el-form-item label="窗口背景不透明度">
              <div
                style="
                  display: flex;
                  align-items: center;
                  gap: 12px;
                  margin-bottom: 8px;
                "
              >
                <el-switch v-model="enableWindowBackgroundOpacity" />
                <span style="font-size: 14px">{{
                  enableWindowBackgroundOpacity ? "已启用" : "已禁用"
                }}</span>
              </div>
              <el-slider
                v-model="windowBackgroundOpacity"
                :min="0"
                :max="1"
                :step="0.05"
                :disabled="!enableWindowBackgroundOpacity"
              />
              <p class="form-item-description">
                降低此值以透出桌面或窗口后的内容。需要开启窗口特效且该开关启用才生效。
              </p>
            </el-form-item>

            <el-form-item label="窗口阴影">
              <div style="display: flex; align-items: center; gap: 8px">
                <el-switch v-model="showWindowShadow" />
                <span style="font-size: 14px">{{
                  showWindowShadow ? "已启用" : "已禁用"
                }}</span>
              </div>
            </el-form-item>
          </el-form>
        </InfoCard>
      </div>
    </div>
  </div>
  <WallpaperAssetPicker
    v-model="wallpaperPickerVisible"
    :mode="wallpaperMode"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted } from "vue";
import InfoCard from "@/components/common/InfoCard.vue";
import WallpaperAssetPicker from "@/components/common/WallpaperAssetPicker.vue";
import {
  openWallpaperDirectory,
  useWallpaperDirectorySlideshow,
} from "@/utils/wallpaperAssets";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useElementSize } from "@vueuse/core";
import { Pipette, RefreshCw } from "lucide-vue-next";
import { useImageViewer } from "@/composables/useImageViewer";
import {
  Picture,
  ArrowLeft,
  ArrowRight,
  VideoPause,
  VideoPlay,
  Sort,
  MagicStick,
  FolderOpened,
  RefreshLeft,
  QuestionFilled,
} from "@element-plus/icons-vue";
import { ElMessageBox } from "element-plus";
import { useThemeAppearance } from "@/composables/useThemeAppearance";
import {
  type WallpaperFit,
  type BlendMode,
  BUILTIN_WALLPAPERS,
} from "@/utils/appSettings";
import { convertFileSrc } from "@/platform/native/core";
import { type } from "@/platform/native/os";
import { revealItemInDir } from "@/platform/native/opener";

const {
  appearanceSettings,
  currentWallpaper,
  currentWallpaperPath,
  currentWallpaperList,
  isSlideshowPaused,
  isShuffleEnabled,
  updateAppearanceSetting,
  selectWallpaper,
  selectBuiltinWallpaper,
  selectWallpaperDirectory,
  clearWallpaper,
  playNextWallpaper,
  playPreviousWallpaper,
  switchToWallpaper,
  toggleSlideshowPlayback,
  toggleShuffle,
  reshuffle,
  refreshWallpaperList,
  extractColorFromCurrentWallpaper,
} = useThemeAppearance();

const wallpaperPickerVisible = ref(false);
const wallpaperLibraryBusy = ref(false);
const wallpaperErrorHandler = createModuleErrorHandler("wallpaper-settings");
async function enableWallpaperLibrary() {
  if (wallpaperLibraryBusy.value) return;
  wallpaperLibraryBusy.value = true;
  try {
    await useWallpaperDirectorySlideshow();
  } catch (error) {
    wallpaperErrorHandler.error(error, "启用壁纸目录轮播失败");
  } finally {
    wallpaperLibraryBusy.value = false;
  }
}
async function showWallpaperDirectory() {
  try {
    await openWallpaperDirectory();
  } catch (error) {
    wallpaperErrorHandler.error(error, "打开壁纸目录失败");
  }
}

const isGlassEffectActive = computed(
  () =>
    appearanceSettings.value.enableUiEffects &&
    appearanceSettings.value.enableUiBlur
);

const imageViewer = useImageViewer();

function showWallpaperPreview() {
  // 保留点击时的图片 URL，轮播换图后仍可定位到预览中的原文件。
  if (currentWallpaper.value) imageViewer.show(currentWallpaper.value);
}

const blendModes: BlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
];

const isLinux = ref(false);

// --- 生命周期钩子 ---
onMounted(() => {
  // 检测操作系统
  isLinux.value = type() === "linux";

  // 如果以轮播模式启动，刷新列表以填充缩略图
  if (wallpaperMode.value === "slideshow") {
    refreshWallpaperList();
  }
});

// --- 响应式布局 ---
// 监听整个壁纸设置卡片的宽度，而不是内部某个 div 的宽度。
// 这样可以避免因内部布局变化（isWideLayout 切换）导致宽度变化，从而产生的无限循环/闪烁问题。
const wallpaperCardRef = ref(null);
const { width: cardWidth } = useElementSize(wallpaperCardRef);
// 当卡片宽度足够时，切换到宽屏布局（缩略图在右侧）。
// 用户反馈在 400px 时可以触发，这里设置为 450px 作为一个稳定的阈值。
const isWideLayout = computed(() => cardWidth.value >= 500);

// --- 缩略图逻辑 ---
const thumbnailContainerRef = ref<HTMLElement | null>(null);
const thumbnailRefs = ref<Record<number, HTMLElement>>({});
const MAX_VISIBLE_THUMBNAILS = 5; // 奇数以保证当前项居中

const currentIndex = computed(
  () => appearanceSettings.value.wallpaperSlideshowCurrentIndex ?? 0
);

async function revealWallpaper() {
  const path = currentWallpaperPath.value;
  if (!path) return;
  try {
    await revealItemInDir(path);
  } catch (error) {
    wallpaperErrorHandler.error(
      error,
      "无法定位当前壁纸，请检查图片是否已移动或删除"
    );
  }
}

const visibleThumbnails = computed(() => {
  const list = currentWallpaperList.value;
  if (list.length === 0) return [];

  const total = list.length;
  const half = Math.floor(MAX_VISIBLE_THUMBNAILS / 2);
  let start = Math.max(0, currentIndex.value - half);
  let end = Math.min(total, start + MAX_VISIBLE_THUMBNAILS);

  if (end - start < MAX_VISIBLE_THUMBNAILS) {
    start = Math.max(0, end - MAX_VISIBLE_THUMBNAILS);
  }

  const thumbnails = [];
  for (let i = start; i < end; i++) {
    const originalIndex = i;
    const path = list[originalIndex];
    thumbnails.push({
      path,
      url: path.startsWith("/wallpapers/") ? path : convertFileSrc(path),
      originalIndex,
      isActive: originalIndex === currentIndex.value,
    });
  }
  return thumbnails;
});

watch(
  currentIndex,
  async (newIndex) => {
    await nextTick();
    const activeThumbnail = thumbnailRefs.value[newIndex];
    if (activeThumbnail && thumbnailContainerRef.value) {
      activeThumbnail.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "center",
      });
    }
  },
  { flush: "post" }
);

// 确认清除壁纸
const confirmClearWallpaper = async () => {
  try {
    await ElMessageBox.confirm(
      "确定要清除当前壁纸吗？此操作不可恢复。",
      "确认清除",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    // 用户确认后执行清除操作
    await clearWallpaper();
  } catch {
    // 用户取消操作，不做任何处理
  }
};

// 吸管功能
interface EyeDropper {
  open(): Promise<{ sRGBHex: string }>;
}

interface WindowWithEyeDropper extends Window {
  EyeDropper?: {
    new (): EyeDropper;
  };
}

const openEyeDropper = async () => {
  // EyeDropper API 不是标准窗口类型定义的一部分。
  // 我们将其转换为扩展后的 Window 类型来访问它。
  const global = window as unknown as WindowWithEyeDropper;
  if (!global.EyeDropper) {
    console.warn("当前环境不支持 EyeDropper API。");
    // 你可以在这里使用 `ElMessage` 来通知用户。
    // 例如：ElMessage.warning('吸管功能不受支持。');
    return;
  }

  try {
    const eyeDropper = new global.EyeDropper();
    const result = await eyeDropper.open();
    // v-model 是一个计算属性，所以我们使用它的 .value 来触发 setter。
    backgroundColorOverlayColor.value = result.sRGBHex;
  } catch (error) {
    // 如果用户取消操作（例如按 Esc），则会执行此代码块。
    console.info("吸管选择已取消。");
  }
};

// 使用 computed 进行双向绑定
const enableWallpaper = computed({
  get: () => appearanceSettings.value.enableWallpaper,
  set: (val) => updateAppearanceSetting({ enableWallpaper: val }),
});

const wallpaperMode = computed({
  get: () => appearanceSettings.value.wallpaperMode,
  set: (val) => updateAppearanceSetting({ wallpaperMode: val }),
});

const wallpaperSource = computed({
  get: () => appearanceSettings.value.wallpaperSource ?? "builtin",
  set: (val) => updateAppearanceSetting({ wallpaperSource: val }),
});

const currentBuiltinWallpaperName = computed(() => {
  const settings = appearanceSettings.value;

  // 如果处于内置壁纸的轮播模式
  if (
    settings.wallpaperMode === "slideshow" &&
    settings.wallpaperSource === "builtin"
  ) {
    const list = currentWallpaperList.value;
    const index = settings.wallpaperSlideshowCurrentIndex ?? 0;

    if (list && list.length > index) {
      const currentUrl = list[index];
      // 内置壁纸 URL 格式通常是 /wallpapers/xxx.jpg
      // 我们需要提取文件名与 BUILTIN_WALLPAPERS 中的 filename 进行匹配
      if (currentUrl) {
        return currentUrl.split("/").pop();
      }
    }
  }

  return appearanceSettings.value.builtinWallpaperName;
});

// 在壁纸模式切换到 'slideshow' 时，主动刷新壁纸列表
watch(wallpaperMode, async (newMode) => {
  if (newMode === "slideshow") {
    await nextTick(); // 等待 DOM 更新
    refreshWallpaperList();
  }
});

const wallpaperSlideshowInterval = computed({
  get: () => appearanceSettings.value.wallpaperSlideshowInterval,
  set: (val) => updateAppearanceSetting({ wallpaperSlideshowInterval: val }),
});

const wallpaperPath = computed({
  get: () => appearanceSettings.value.wallpaperPath,
  set: (val) => updateAppearanceSetting({ wallpaperPath: val }),
});

const wallpaperSlideshowPath = computed({
  get: () => appearanceSettings.value.wallpaperSlideshowPath,
  set: (val) => updateAppearanceSetting({ wallpaperSlideshowPath: val }),
});

const wallpaperFit = computed({
  get: () => appearanceSettings.value.wallpaperFit,
  set: (val: WallpaperFit) => updateAppearanceSetting({ wallpaperFit: val }),
});

const wallpaperTileScale = computed({
  get: () => appearanceSettings.value.wallpaperTileOptions?.scale ?? 1.0,
  set: (val) =>
    updateAppearanceSetting(
      {
        wallpaperTileOptions: {
          ...appearanceSettings.value.wallpaperTileOptions,
          scale: val,
        },
      },
      { debounceUi: true }
    ),
});

const wallpaperTileRotation = computed({
  get: () => appearanceSettings.value.wallpaperTileOptions?.rotation ?? 0,
  set: (val) =>
    updateAppearanceSetting(
      {
        wallpaperTileOptions: {
          ...appearanceSettings.value.wallpaperTileOptions,
          rotation: val,
        },
      },
      { debounceUi: true }
    ),
});

const wallpaperTileFlipHorizontal = computed({
  get: () =>
    appearanceSettings.value.wallpaperTileOptions?.flipHorizontal ?? false,
  set: (val) =>
    updateAppearanceSetting({
      wallpaperTileOptions: {
        ...appearanceSettings.value.wallpaperTileOptions,
        flipHorizontal: val,
      },
    }),
});

const wallpaperTileFlipVertical = computed({
  get: () =>
    appearanceSettings.value.wallpaperTileOptions?.flipVertical ?? false,
  set: (val) =>
    updateAppearanceSetting({
      wallpaperTileOptions: {
        ...appearanceSettings.value.wallpaperTileOptions,
        flipVertical: val,
      },
    }),
});

const wallpaperOpacity = computed({
  get: () => appearanceSettings.value.wallpaperOpacity,
  set: (val) =>
    updateAppearanceSetting({ wallpaperOpacity: val }, { debounceUi: true }),
});

const enableUiEffects = computed({
  get: () => appearanceSettings.value.enableUiEffects,
  set: (val) => updateAppearanceSetting({ enableUiEffects: val }),
});

const enableUiBlur = computed({
  get: () => appearanceSettings.value.enableUiBlur,
  set: (val) => updateAppearanceSetting({ enableUiBlur: val }),
});

const uiBaseOpacity = computed({
  get: () => appearanceSettings.value.uiBaseOpacity,
  set: (val) =>
    updateAppearanceSetting({ uiBaseOpacity: val }, { debounceUi: true }),
});

const floatingMinOpacity = computed({
  get: () => appearanceSettings.value.floatingMinOpacity ?? 0.85,
  set: (val: number) =>
    updateAppearanceSetting({ floatingMinOpacity: val }, { debounceUi: true }),
});
const detachedUiBaseOpacity = computed({
  get: () => appearanceSettings.value.detachedUiBaseOpacity ?? 0.7,
  set: (val) =>
    updateAppearanceSetting(
      { detachedUiBaseOpacity: val },
      { debounceUi: true }
    ),
});

const uiBlurIntensity = computed({
  get: () => appearanceSettings.value.uiBlurIntensity,
  set: (val) =>
    updateAppearanceSetting({ uiBlurIntensity: val }, { debounceUi: true }),
});

const chatMessageBlurFactor = computed({
  get: () => appearanceSettings.value.chatMessageBlurFactor ?? 1,
  set: (val) =>
    updateAppearanceSetting(
      { chatMessageBlurFactor: val },
      { debounceUi: true }
    ),
});

const borderOpacity = computed({
  get: () => appearanceSettings.value.borderOpacity,
  set: (val) =>
    updateAppearanceSetting({ borderOpacity: val }, { debounceUi: true }),
});

const borderWidth = computed({
  get: () => appearanceSettings.value.borderWidth ?? 1,
  set: (val) =>
    updateAppearanceSetting({ borderWidth: val }, { debounceUi: true }),
});

const windowEffect = computed({
  get: () => appearanceSettings.value.windowEffect,
  set: (val) => updateAppearanceSetting({ windowEffect: val }),
});

const windowBackgroundOpacity = computed({
  get: () => appearanceSettings.value.windowBackgroundOpacity,
  set: (val) =>
    updateAppearanceSetting(
      { windowBackgroundOpacity: val },
      { debounceUi: true }
    ),
});

const enableWindowBackgroundOpacity = computed({
  get: () => appearanceSettings.value.enableWindowBackgroundOpacity ?? false,
  set: (val) => updateAppearanceSetting({ enableWindowBackgroundOpacity: val }),
});

const codeBlockOpacity = computed({
  get: () => appearanceSettings.value.codeBlockOpacity,
  set: (val) =>
    updateAppearanceSetting({ codeBlockOpacity: val }, { debounceUi: true }),
});

const enableWindowEffects = computed({
  get: () => appearanceSettings.value.enableWindowEffects ?? true,
  set: (val) => updateAppearanceSetting({ enableWindowEffects: val }),
});

const showWindowShadow = computed({
  get: () => appearanceSettings.value.showWindowShadow ?? true,
  set: (val) => updateAppearanceSetting({ showWindowShadow: val }),
});

// --- 背景色叠加 ---
const backgroundColorOverlayEnabled = computed({
  get: () => appearanceSettings.value.backgroundColorOverlayEnabled ?? false,
  set: (val) => updateAppearanceSetting({ backgroundColorOverlayEnabled: val }),
});

const backgroundColorOverlayColor = computed({
  get: () => appearanceSettings.value.backgroundColorOverlayColor ?? "#409eff",
  set: (val) => updateAppearanceSetting({ backgroundColorOverlayColor: val }),
});

// 计算实际生效的叠加颜色
const effectiveOverlayColor = computed(() => {
  return autoExtractColorFromWallpaper.value &&
    appearanceSettings.value.wallpaperExtractedColor
    ? appearanceSettings.value.wallpaperExtractedColor
    : (appearanceSettings.value.backgroundColorOverlayColor ?? "#409eff");
});

// 处理手动颜色输入
const onOverlayColorChange = (val: string) => {
  updateAppearanceSetting({ backgroundColorOverlayColor: val });
};

const backgroundColorOverlayOpacity = computed({
  get: () => appearanceSettings.value.backgroundColorOverlayOpacity ?? 0.3,
  set: (val) =>
    updateAppearanceSetting(
      { backgroundColorOverlayOpacity: val },
      { debounceUi: true }
    ),
});

const backgroundColorOverlayBlendMode = computed({
  get: () =>
    appearanceSettings.value.backgroundColorOverlayBlendMode ?? "overlay",
  set: (val: BlendMode) =>
    updateAppearanceSetting({ backgroundColorOverlayBlendMode: val }),
});

const autoExtractColorFromWallpaper = computed({
  get: () => appearanceSettings.value.autoExtractColorFromWallpaper ?? false,
  set: (val) => updateAppearanceSetting({ autoExtractColorFromWallpaper: val }),
});

// --- 主题色提取 ---
const autoExtractThemeColorFromWallpaper = computed({
  get: () =>
    appearanceSettings.value.autoExtractThemeColorFromWallpaper ?? false,
  set: (val) =>
    updateAppearanceSetting({ autoExtractThemeColorFromWallpaper: val }),
});

const themeColorExtractionStrategy = computed({
  get: () => appearanceSettings.value.themeColorExtractionStrategy ?? "vibrant",
  set: (val: "vibrant" | "light-vibrant" | "dark-vibrant" | "muted") =>
    updateAppearanceSetting({ themeColorExtractionStrategy: val }),
});

const wallpaperPreviewStyle = computed(() => {
  // currentWallpaper 已经是一个转换后的 asset URL 或空字符串
  const imageUrl = currentWallpaper.value;

  const baseStyle: Record<string, string> = {
    // 在 url() 中使用引号以处理路径中的特殊字符 (如括号)
    // 如果 URL 为空，则将背景设置为 none
    backgroundImage: imageUrl ? `url("${imageUrl}")` : "none",
    backgroundPosition: "center",
  };

  const fit = wallpaperFit.value;
  if (fit === "tile") {
    const scale = wallpaperTileScale.value;
    baseStyle.backgroundSize = `${scale * 100}%`;
    baseStyle.backgroundRepeat = "repeat";
    // 预览中不展示 transform，因为它会应用到整个 div，效果不对
  } else {
    const sizeMap: Record<string, string> = {
      cover: "cover",
      contain: "contain",
      fill: "100% 100%",
    };
    baseStyle.backgroundSize = sizeMap[fit] ?? "cover";
    baseStyle.backgroundRepeat = "no-repeat";
  }

  return baseStyle;
});
</script>

<style scoped>
.wallpaper-library-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 18px;
}
.wallpaper-library-actions .el-button {
  margin-left: 0;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.setting-group-divider {
  margin: 12px 0;
}

.setting-group-divider .el-divider__text {
  padding: 0 12px;
  border: none;
}

:deep(.el-divider__text) {
  background-color: transparent;
}

.divider-content {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.color-overlay-group {
  transition: all 0.3s ease;
}

.color-overlay-group.is-disabled,
.blur-group.is-disabled {
  opacity: 0.5;
  pointer-events: none;
}

.blur-group {
  transition: all 0.3s ease;
}

.theme-appearance-settings {
  padding: 0;
}

.settings-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 20px;
}

@media (max-width: 1199px) {
  .settings-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.right-column-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.wallpaper-preview-container {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%; /* 确保占据全宽 */
}

.wallpaper-preview.is-clickable {
  cursor: pointer;
}

.wallpaper-preview {
  width: 100%;
  /* 在窄模式下，aspect-ratio 比固定高度更好 */
  aspect-ratio: 16 / 9;
  height: auto;
  min-height: 200px;
  max-height: 400px;
  border-radius: 8px;
  border: 1px dashed var(--border-color);
  display: flex;
  justify-content: center;
  align-items: center;
  color: var(--text-color-light);
  background-color: var(--card-bg);
  transition: all 0.3s ease;
  flex-shrink: 0; /* 防止在列布局中收缩 */
}

.slideshow-controls-container {
  margin-top: 12px;
  background-color: var(--card-bg);
  padding: 8px;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
}

.slideshow-controls {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap; /* 允许控件在较小的屏幕上换行 */
}

.thumbnail-wrapper {
  overflow: hidden; /* 用于容器的圆角 */
  background-color: var(--card-bg);
  padding: 8px;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
}

.thumbnail-container {
  display: flex;
  gap: 8px;
  overflow-x: hidden; /* 防止水平滚动条 */
  padding: 4px;
}

.thumbnail-item {
  width: 80px;
  height: auto;
  aspect-ratio: 4 / 3;
  border-radius: 4px;
  cursor: pointer;
  border: 2px solid transparent;
  flex-shrink: 1; /* 允许收缩 */
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  overflow: hidden;
}

.thumbnail-item.active {
  border-color: var(--el-color-primary);
}

.thumbnail-item:hover {
  border-color: var(--el-color-primary);
}

.thumbnail-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 2px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.empty-state .el-icon {
  font-size: 32px;
}

.tile-options {
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  padding: 20px 20px 0 20px;
  margin-bottom: 18px;
}

.button-group {
  display: flex;
  gap: 12px;
  margin-bottom: 18px; /* 与 el-form-item 的默认 bottom-margin 对齐 */
}

.form-item-description {
  font-size: 12px;
  color: var(--text-color-light);
  margin-top: 4px;
  line-height: 1.4;
}

.wallpaper-preview-wrapper {
  margin-bottom: 22px;
}

.custom-form-label {
  color: var(--el-text-color-regular);
  font-size: var(--el-form-label-font-size);
  line-height: 22px;
  margin-bottom: 8px;
  display: block;
}

/* --- 宽屏布局样式 --- */
.wallpaper-preview-container.wide-layout {
  flex-direction: row;
  align-items: stretch; /* 使项目具有相同高度 */
  gap: 12px;
}

.wallpaper-preview-container.wide-layout .wallpaper-preview {
  flex: 1 1 0; /* 可增长和收缩，基础值为 0 */
  min-width: 0; /* 收缩的关键 */
  height: auto; /* 让 flexbox 控制高度 */
  max-height: none;
  aspect-ratio: auto; /* 防止宽高比限制宽度 */
}

.wallpaper-preview-container.wide-layout .thumbnail-wrapper {
  flex: 0 0 120px; /* 不增长，不收缩，基础值为 120px */
  width: 120px;
  height: auto; /* 匹配预览的高度 */
  display: flex;
  flex-direction: column;
}

.wallpaper-preview-container.wide-layout .thumbnail-container {
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  height: 100%;
  padding-right: 4px;
  flex: 1;
  min-height: 0;
}

.wallpaper-preview-container.wide-layout .thumbnail-item {
  width: 100%;
  height: 60px;
}

.full-width {
  width: 100%;
}

/* 防止 el-slider 手柄在两端时溢出导致滚动条 */
:deep(.el-slider) {
  padding: 0 8px;
  box-sizing: border-box;
}

:deep(.el-card__header) {
  padding: 12px 20px;
  font-size: 16px;
  font-weight: 500;
}

.color-picker-with-input {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.color-picker-with-input .el-input {
  /* 让输入字段占据剩余空间 */
  flex: 1;
}

.extracted-color-preview-mini {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid var(--border-color);
  margin-right: 4px;
  flex-shrink: 0;
}

.builtin-wallpaper-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 12px;
  margin-bottom: 22px;
}

.builtin-wallpaper-item {
  cursor: pointer;
  border-radius: 8px;
  overflow: hidden;
  border: 2px solid transparent;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  position: relative;
  aspect-ratio: 16 / 9;
  background-color: var(--card-bg);
}

.builtin-wallpaper-item:hover {
  border-color: var(--el-color-primary);
}

.builtin-wallpaper-item.active {
  border-color: var(--el-color-primary);
  box-shadow: inset 0 0 0 2px var(--el-color-primary-light-5);
}

.builtin-wallpaper-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.wallpaper-name {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background: rgba(0, 0, 0, 0.6);
  color: white;
  font-size: 12px;
  padding: 6px;
  text-align: center;
  backdrop-filter: blur(4px);
  opacity: 0;
  transition: opacity 0.2s ease;
  /* 修复圆角溢出问题：父元素 radius 8px - border 2px = 6px */
  border-bottom-left-radius: 6px;
  border-bottom-right-radius: 6px;
}

.builtin-wallpaper-item:hover .wallpaper-name,
.builtin-wallpaper-item.active .wallpaper-name {
  opacity: 1;
}
</style>
