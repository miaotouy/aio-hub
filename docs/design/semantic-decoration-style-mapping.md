# 容器语义与装饰样式

状态：常驻规范 · 更新于 2026-12-07
范围：桌面 `src/**` 与移动 `mobile/src/**` 的卡片、列表、提示和富文本内容块。

本轮按独立样式位置盘点 74 处（桌面 54、移动 6、测试与示例 14）。状态和颜色变体合并计数。完整清单及迁移记录可在 Git 历史中按 `docs/Plan/left-accent-visual-refactor-plan.md` 查阅。

## 语义映射

| 场景 | 表现方式 |
| --- | --- |
| 普通卡片、日记、折叠块、推理内容 | 完整细边框、圆角、标题层级；需要时轻染顶栏 |
| 信息、成功、警告、错误 | 语义图标或状态标签、浅底色、完整语义细框 |
| 导航和列表选中项 | 内缩圆头短胶囊与浅色背景；紧凑表格采用整行高亮 |
| 角色、事件类型、日志级别 | 图标、文字标签或小状态点 |
| 分区标题 | 字重、间距、图标或细底线 |
| Markdown / HTML 引用 | 3px 低饱和左线，左侧直角、右侧圆角 |
| 键盘焦点 | `:focus-visible` 轮廓，独立于选中态 |
| 拖拽和调整尺寸 | 实际手柄、光标与激活反馈 |

圆角卡片使用完整细边框。选中、告警和角色各自承担清晰的语义，避免在圆角外框上叠加加粗左边框。

## 主题与表面

视觉值使用已有主题变量。独立表面以 `--card-bg` 为基底；卡片内部的提示使用透明混色，使父表面继续可见。

```css
.surface-semantic {
  --tone: var(--warning-color);
  background: color-mix(in srgb, var(--tone) 9%, var(--card-bg));
  border: var(--border-width) solid
    color-mix(in srgb, var(--tone) 28%, var(--border-color));
  border-radius: 8px;
  color: var(--text-color);
  backdrop-filter: blur(var(--ui-blur));
}

.surface-semantic--nested {
  background: color-mix(in srgb, var(--tone) 9%, transparent);
  border-radius: 6px;
  backdrop-filter: none;
}
```

9% 和 28% 是公共提示块当前采用的配方，局部调整结合亮色、暗色和壁纸透明主题检查。文字使用正常前景色，图标和状态标签承担语义色。避免把语义色透明度再乘 `--card-opacity`，否则透明主题下提示会过淡。

模糊遵循[工作区表面规范](workspace-surface-layout.md)：直接承载在页面或消息流上的表面使用 `blur(var(--ui-blur))`；已有弹窗、侧栏或卡片中的提示显式关闭重复模糊。

## 提示块

桌面公共样式入口为 `src/styles/components.css`，移动端为 `mobile/src/assets/styles/theme.css`。使用 `.aio-callout`，按需要叠加：

- `--info / --primary / --success / --warning / --danger`：语义颜色。
- `--nested`：卡片内的次级表面，关闭模糊。
- `--compact`：紧凑内边距。

这些类负责表面与内边距。布局、间距、图标尺寸和操作区由业务组件维护。已有状态文字或图标可直接复用，错误同时给出可行动的说明。

## 选中态

```css
.item {
  position: relative;
  padding: 10px 12px;
}
.item.selected {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
}
.item.selected::before {
  content: "";
  position: absolute;
  inset-inline-start: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 18px;
  max-height: 50%;
  border-radius: 99px;
  background: var(--primary-color);
  pointer-events: none;
}
```

胶囊与文字、图标、拖拽柄之间预留稳定空间；选中前后内边距和尺寸保持一致。紧凑表格、颜色编辑行使用整行高亮。跨多行消息片段选区保留 2px 低饱和内侧边界，便于定位整个选区。

```css
.interactive:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
```

悬停反馈使用边框、背景或文字颜色，保持卡片位置与尺寸稳定。

## 内容块、引用与状态

日记和工具调用使用完整细框、标题栏与折叠按钮建立层级。运行、成功和失败由既有图标及状态标签表达。高密度日志、角色卡片和步骤类型优先复用已有标签；新增装饰伪元素设置 `pointer-events: none`。

```css
blockquote {
  border: 0;
  border-left: 3px solid
    color-mix(in srgb, var(--primary-color) 65%, transparent);
  border-radius: 0 4px 4px 0;
  background: var(--hover-bg);
}
```

富文本引用支持 `--md-blockquote-*` 自定义变量。提示节点按类型变量、通用变量、主题默认值依次取值，例如 `--md-alert-warning-bg-color` → `--md-alert-bg-color` → 主题混色。提示正文的颜色回退继续保留段落配色。用户显式配置继续生效。

树形层级线、面板分隔、拖动反馈、图标轴线、类型图例按原有结构语义维护；首页艺术字保留其风格化双侧彩边。

## 验证

样式改动合并运行对应端的类型检查和 Vite 构建，并在实际运行界面检查亮色、暗色及透明壁纸主题。重点检查文字对比度、细边框、胶囊空间和移动窄屏。具有折叠、选中等交互的组件继续验证已有操作。
