# 主题系统架构

本文档详细介绍了 AIO Hub 的动态主题系统，该系统实现了深色模式切换、自定义主题色以及与 Element Plus 组件库的深度集成。

## 1. 架构概览

AIO Hub 的主题系统基于 **CSS 变量 (CSS Custom Properties)** 和 **VueUse** 构建，实现了高性能的动态换肤。

- **核心特性**:
  - **自动/手动模式**: 支持跟随系统 (`auto`) 或强制指定 (`light`/`dark`)。
  - **动态色板**: 仅需指定一个主色，自动生成全套色阶（Light/Dark 变体）。
  - **持久化**: 主题设置自动保存并跨窗口同步。
  - **无闪烁加载**: 在应用启动初期即应用缓存的主题配置。

## 2. 核心组件

### 2.1 状态管理 (`useTheme.ts`)

`useTheme` Composable 是主题系统的状态中心。

- **`currentTheme`**: 存储用户设置的主题模式 ('auto' | 'light' | 'dark')。
- **`isDark`**: 响应式的布尔值，表示当前实际是否为深色模式（由 `useDark` 管理）。
- **`applyTheme`**: 切换主题模式，并处理 `auto` 模式下的系统监听。

### 2.2 图标自适应系统 (`DynamicIcon.vue` & `useThemeAwareIcon.ts`)

为了解决外部 SVG 图标在深色模式下可能因硬编码颜色（如纯黑/纯白）而不可见的问题，系统实现了一套智能颜色反转机制。

- **`DynamicIcon` 组件**: 统一的图标渲染入口，支持远程 URL、本地路径、SVG 和位图。
- **`useThemeAwareIcon` 逻辑**:
  - **智能识别**: 自动识别 SVG 中的单色部分（黑色 `#000` 或白色 `#fff`）。
  - **动态替换**: 将这些单色属性（`fill`, `stroke`）替换为 CSS 变量 `currentColor`。
  - **彩色保留**: 非黑白的彩色部分保持不变，确保品牌色或多色图标的视觉呈现。
  - **CSS 联动**: 在组件样式中，`.dynamic-icon` 默认绑定 `color: var(--el-text-color-primary)`，从而实现图标随主题自动切换颜色。

### 2.3 颜色引擎 (`src/utils/themeColors.ts`)

负责颜色的计算逻辑，由 `main.ts` 或 `useTheme.ts` 调用进行注入。

- **`applyThemeColors`**: 接收基础色（如 `primary`），动态计算出色阶并注入到 `document.documentElement` 的 style 属性中（主要用于覆盖 Element Plus 的变量）。
- **颜色算法**:
  - **`lightenColor` / `darkenColor`**: 基于 RGB 混合算法生成颜色的变体。
  - **智能反转**: 在深色模式下，生成色阶时会自动调整混合比例，以确保视觉层级的一致性。
  - **壁纸提取色避碰保护 (Semantic Hue Collision Avoidance)**:
    - 自动提取的主题色会在 **OKLCH 色彩空间** 中避开应用语义关键色附近的色相区间（包括成功绿、警告黄/橙、危险红以及高彩度信息蓝等关键语义色带）。
    - 碰撞判定：当壁纸主色调落入关键语义色的色相阈值保护范围（如 $H \pm \Delta H$）且彩度 $C$ 超过临界值时，颜色引擎会自动偏移其色相至安全的中性或邻近非关键区间。
    - 保真特性：**只在发生碰撞时调整色相，完整保留原始提取色的亮度和彩度**，既保证了从壁纸提取色调的质感与自然感，又彻底避免了主题主色与“错误/成功/告警”状态产生视觉混淆。手动指定的主题色不受此规则限制。

### 2.4 全局初始化 (`App.vue`)

- **初始化**: 在 `onMounted` 中调用 `initThemeAppearance`。
- **监听**: 监听 `app-settings-changed` 事件，实现跨窗口的主题同步（如在设置页修改主题，主窗口即时响应）。

## 3. CSS 变量体系

系统主要维护两类 CSS 变量：

### 3.1 基础变量 (Base Variables)

定义在 `src/styles/variables.css` 中，由 `src/styles/index.css` 引入：

```css
:root {
  --bg-color: #f4f4f4;
  --container-bg: #fff;
  --text-color: #333;
  --border-color: rgba(var(--border-color-rgb), var(--border-opacity));
  /* ... */
}

html.dark {
  --bg-color: #1a1a1a;
  --container-bg: #242424;
  --text-color: #e5e5e5;
  --border-color: rgba(var(--border-color-rgb), var(--border-opacity));
  /* ... */
}
```

### 3.2 常用变量映射

`variables.css` 集中提供下列常用别名，统一引用现有语义变量，随深浅主题、自定义主色和表面透明度更新。组件优先使用语义变量；已有常用别名可直接使用，零散错名在引用处修正。

| 常用名称 | 映射 |
| --- | --- |
| `--text-primary`、`--text-color-primary`、`--text-color-regular` | `--text-color` |
| `--text-secondary`、`--text-color-secondary`、`--text-color-tertiary`、`--text-color-placeholder` | `--text-color-light`；辅助文字保持可读 |
| `--bg-secondary`、`--bg-color-soft` | `--container-bg` |
| `--bg-color-page` | `--bg-color` |
| `--fill-color`、`--fill-color-light` | `--card-bg` |
| `--primary-rgb` | `--primary-color-rgb`，逗号分隔的 RGB 通道 |
| `--primary-color-light` | 15% 主色与透明混合，供淡背景使用；交互描边用 `--primary-color` |
| `--hover-bg` | 6% 主文字色与透明混合，供中性悬停反馈使用 |
| `--border-color-hover` | 45% 次文字色与透明混合 |
| `--border-color-lighter` | `--border-color-light` |
| `--border-radius-base` | `--el-border-radius-base` |
| `--font-family-mono` | 系统等宽字体栈 |

富文本渲染器的内容别名仍保留组件作用域。全局主题映射为普通界面提供同名变量，组件内部可继续覆盖。

### 3.3 动态变量 (Dynamic Variables)

由 `themeColors.ts` 动态注入：

- **`--primary-color`**: 主色调。
- **`--primary-color-rgb` / `--el-color-primary-rgb`**: 同步生成的主色 RGB 通道值，供透明背景、边框和阴影使用。
- **`--el-color-primary`**: Element Plus 主色。
- **`--el-color-primary-light-[1-9]`**: 自动生成的主色变体；深色模式下这些色阶会变暗，颜色始终不透明。装饰性背景使用下文的透明染色写法；卡片和列表项的悬停边框使用 `--el-color-primary`。

## 4. 扩展指南

### 添加新的语义化颜色

1.  在 `themeColors.ts` 的 `applyThemeColors` 函数参数中添加新字段。
2.  添加对应的 CSS 变量生成逻辑。
3.  在组件中使用 `var(--new-color)`。

### 适配自定义组件

确保组件样式不使用硬编码的颜色值，而是引用 CSS 变量：

```css
.my-component {
  background-color: var(--card-bg); /* 跟随卡片透明度与颜色叠加 */
  color: var(--text-color); /* ✅ 正确 */
  border: 1px solid #ccc; /* ❌ 错误：在深色模式下会太亮 */
  border: var(--border-width) solid var(--border-color); /* ✅ 正确 */
}
```

## 5. 主题外观系统 (Theme Appearance)

除了基础的颜色主题（亮/暗模式、主色调）外，AIO Hub 还包含一个强大的**主题外观系统**，负责管理应用的视觉“质感”，如透明度、模糊效果和壁纸。该系统的核心是 `src/composables/useThemeAppearance.ts`。

### 5.1 核心功能

该系统独立于颜色主题，专注于更高级的视觉定制：

- **动态壁纸**:
  - 支持**静态图片**、**内置自选轮播**和**文件夹轮播**。
  - 提供多种填充方式 (`cover`, `contain`, `fill`, `tile`)。
  - 轮播模式支持间隔设置、随机播放和手动控制。
- **界面质感 (Glassmorphism)**:
  - **UI 模糊**: 为UI元素（如卡片、侧边栏）添加可调节强度的背景模糊（毛玻璃）效果。
  - **分层透明度**: UI 元素（卡片、输入框、侧边栏等）的背景透明度可独立或联动调节，创造视觉层次感。
  - **分离窗口独立设置**: 分离出的独立窗口可以拥有与主窗口不同的透明度配置。
- **背景色叠加**:
  - 在UI背景之上混合一层颜色，支持多种**混合模式** (`overlay`, `multiply` 等)。
  - **智能颜色提取**: 可自动从当前壁纸中提取主色调，并将其作为叠加颜色，使UI与壁纸风格协调统一。
- **窗口特效 (实验性)**:
  - 通过与 Tauri 后端交互，应用操作系统级别的窗口背景特效，如 Windows 平台的 `Mica` 和 `Acrylic`，以及 macOS 的 `blur`。

### 5.2 核心模块

#### 5.2.1 逻辑核心 (`useThemeAppearance.ts`)

这个 Composable 是整个外观系统的中枢，负责所有逻辑处理：

- **状态管理**: 维护一个响应式的 `appearanceSettings` 对象，包含所有外观相关的配置。
- **CSS 变量注入**: 监听 `appearanceSettings` 的变化，并动态地将对应的样式（如透明度、模糊值、壁纸URL）计算并注入到 `document.documentElement` 的 CSS 变量中。
- **持久化**: 使用 `appSettingsManager` 自动保存用户的外观设置。
- **副作用处理**: 管理壁纸轮播的定时器、调用 Tauri `invoke` 来应用窗口特效。
- **接口暴露**: 导出 `useThemeAppearance` 函数，供UI组件消费状态和调用控制方法（如 `selectWallpaper`, `updateAppearanceSetting`）。

#### 5.2.2 用户界面 (`ThemeAppearanceSettings.vue`)

该组件是外观系统的可视化配置面板，位于设置 -> 通用 -> 外观质感。

- **功能**: 为 `useThemeAppearance.ts` 管理的所有状态提供了完整的UI控件（开关、滑块、颜色选择器、下拉菜单等）。
- **交互**: 用户通过操作UI控件，调用从 `useThemeAppearance` 获取的函数来更新应用的外观设置。

### 5.3 关键 CSS 变量

外观系统通过注入以下关键的 CSS 变量来工作，组件开发时应优先使用这些变量以确保兼容性：

```css
:root {
  /* --- 壁纸 --- */
  --wallpaper-url: url(...);
  --wallpaper-opacity: 0.5;
  --wallpaper-size: cover;

  /* --- UI 质感 --- */
  --ui-blur: 15px; /* UI 元素的背景模糊强度，由 JS 动态更新 */
  --chat-message-bg-blur: 15px; /* 聊天消息背景模糊强度 = UI 模糊强度 × 消息系数 */
  --border-opacity: 0.9;

  /* --- 动态计算的背景色 (由 useThemeAppearance.ts 注入，包含透明度和颜色叠加) --- */
  --card-bg: rgba(...);
  --sidebar-bg: rgba(...);
  --container-bg: rgba(...);
  --input-bg: rgba(...);

  /* --- 窗口特效 --- */
  --window-bg-opacity: 0.8; /* 控制整个窗口背景的透明度 */
}
```

### 5.4 适配指南

为了让自定义组件能够正确响应外观系统的设置，开发时应遵循 `src/styles/theme-appearance.css` 中定义的规范：

- **浮层底色**: 弹窗和抽屉使用 `--floating-card-bg`，提示气泡与箭头使用 `--floating-container-bg`。两者沿用各自的主题混色和分层偏移，再应用「界面质感 → 浮层最低不透明度」（默认 85%，设为 0% 时跟随原层）。遮罩单独控制。
- **容器背景**: 按用途使用 `--card-bg`、`--input-bg`、`--sidebar-bg`、`--container-bg`，让表面跟随外观透明度和颜色叠加。
- **图标底色、选中和悬停染色**: 使用 `color-mix(in srgb, var(--el-color-primary) 12%, transparent)`；已有主题 RGB 通道的场景也可使用 `rgba(var(--el-color-primary-rgb), 0.12)`。语义状态色沿用同样的透明混合方式。`--el-color-*-light-*` 只调整颜色明暗，直接铺作装饰背景会形成实色块；主题变量的选择需同时考虑颜色和透明度。主操作按钮、颜色样本等需要实色的内容按其用途保留。
- **模糊**: 常规毛玻璃组件使用 `backdrop-filter: blur(var(--ui-blur));`；聊天消息背景使用专用的 `--chat-message-bg-blur`，以响应消息模糊系数。
- **边框**: 边框颜色应使用 `var(--border-color)`，其透明度会受 `--border-opacity` 的影响。
- **主窗口外框**: 标题栏和侧栏共用 `MainLayout.vue` 中的背景层，由该层承载 `--sidebar-bg` 和 UI 模糊。蒙版露出主工作区，并与内容裁切共用 `--workspace-corner-radius` 左上圆角；侧栏宽度和蒙版位置同步过渡。分离窗口的标题栏继续独立绘制背景与模糊。
- **活动页外框配色**：[窗口外框](../../src/composables/useWindowShell.ts)由主窗和独立工具窗分别提供。活动页临时指定[配色](../../src/styles/window-shell.css)，背景、标题栏、常驻导航及抽屉和下拉菜单各自接收。渐变沿用 `--sidebar-opacity`，作者 CSS 留在 Chat 的作用域。切换页面时恢复桌面配色，详见[设计与实测](../design/workspace-appearance.md)。

新增背景样式需在真实窗口检查浅色、深色和低透明度外观；展开区、悬停与选中态一起查看。类型检查和构建负责发现代码及打包问题，透明质感由实际界面走查确认。

通过这种方式，所有UI元素都能与用户的个性化设置保持一致，提供统一且高度可定制的视觉体验。

---

## 6. 平台外观与门户交互 (Platform Appearance & Portal Interaction)

在 v0.7.0 中，围绕桌面主页工作台与全局反馈交互进行了多维度质感升级：

### 6.1 首页磁贴与工具目录

[首页](../../src/views/HomePage.vue)在定高工作区内切换磁贴和完整目录，搜索框保持挂载。切换时只让当前视图接收滚动，清空搜索恢复原来的视图和位置。

- **磁贴**（`HomeTiles.vue`）：小块使用 `--card-bg`，宽块在同一底色上混入主题色，模糊沿用 `--ui-blur`。CSS Grid 按固定顺序换行，整理时通过 `VueDraggableNext` 手柄拖动或用按钮移动。尺寸和顺序保存在 `settings.homeTiles`。
- **目录**（`HomeToolCatalog.vue`）：沿用四种卡片样式和四个方向的分类栏。底部预览单独展示一行紧凑入口，列数随容器宽度变化，短窗口保留「全部工具」按钮。
- **首页选项**（`HomeOptions.vue`）：缩略图选择进入首页时的目录展开程度。趣味标题和副标题由 `HomeDoodle.vue` 在磁贴视图展示。

### 6.2 顶部轻量浮动消息宿主 (`TopMessageHost.vue`)

为解决传统阻塞式模态弹窗或突兀的 Toast 通知对沉浸式编码/工作流造成的打断：

- **非阻断式悬浮挂载**：挂载于主窗口顶部安全视口中央，采用半透明毛玻璃特效与微动效入场。
- **优先级与生命周期管理**：自动队列调度、智能时长悬停、多类型（信息、成功、告警）轻量图标与操作入口，提供“润物细无声”的全局反馈。

### 内置壁纸与轮播范围

`src/utils/builtinWallpapers.ts` 按发行批次登记壁纸，最新组排在最前。ID 与 `public/wallpapers/<id>.webp` 和 `previews/<id>.webp` 对应；新增批次时保留旧 ID 和经典组原始顺序，供旧 PNG 名称和轮播下标迁移。静态选择与轮播进度分开保存，轮播优先保持当前图片，重启按 ID 恢复。

初始化外观时，仅为未记录的 ID 写入 `builtinWallpaperAutoSelectNew`（默认开启）的值，保留 `builtinWallpaperSelection` 中明确关闭的项。界面按组展示，播放列表先跨组筛选再洗牌；清空后停止内置轮播并移除当前背景。

### 默认壁纸目录与资产导入

共用 `src/utils/wallpaperAssets.ts` 管理 `getAppConfigDir()/wallpapers`。图片按资产 ID 与实际扩展名保存独立副本，重复加入复用同一文件；已有副本大小与原图不一致时重新复制。设为壁纸在保存后更新 `enableWallpaper`、`wallpaperSource: custom`、`wallpaperMode: static` 与 `wallpaperPath`。加入目录仅保存图片；显式启用目录轮播时设置现有 `wallpaperSlideshowPath`。

壁纸设置使用独立分页查询的 `WallpaperAssetPicker` 选图；生图与资产管理器共用图片操作。保存完成后发布 `wallpaper-directory-changed`，主题运行态仅对当前选中的对应自定义轮播目录刷新，保留当前图片和暂停状态。订阅随主题初始化建立、随清理释放。配置格式沿用现有外观设置。

「设为壁纸」还会发布 `wallpaper-asset-selected`，携带副本路径。各窗口通过现有外观更新入口切换为该静态壁纸并停止轮播，后续保存沿用更新后的配置；分离工具窗口中的选择会同步到主窗口及其他已打开窗口。

### 6.3 壁纸主题色提取语义色相避碰保护 (Semantic Hue Collision Avoidance)

为了让自动提取的壁纸主题色与整个平台的交互规范完美融合，颜色引擎引入了智能避碰机制：

- **OKLCH 色彩感知建模**：在感知均匀的 OKLCH 色彩空间下实时分析壁纸主色。
- **语义色保护区隔离**：硬性划定危险（红色系 $H \approx 20^\circ \sim 40^\circ$）、告警（橙黄色系 $H \approx 70^\circ \sim 95^\circ$）、成功（绿色系 $H \approx 135^\circ \sim 155^\circ$）等系统关键状态色相区间。
- **碰撞平移与保真**：若提取的主题色落在上述保护区间且彩度超过安全阈值，算法仅微幅旋转色相至相邻中性安全带，同时严格保留原色彩的明度（Luminance）与彩度（Chroma），确保在不产生视觉歧义的前提下最大化保留原图质感。
