# Chat 外观调研：别人怎样做图层、预设继承和 CSS 编辑

2026-12-24 · 配套[设计草案](chat-appearance.md)。以下依据公开文档和源码，未安装第三方扩展。各节将外部项目的做法与 AIO Hub 的设计建议分开记录。

## 最接近的实物：同一套主题既能拖图，又能手写 CSS

[Lab-Fox / sillytavern-desktop 的主题作者指南](https://github.com/Lab-Fox/sillytavern-desktop/blob/main/docs/THEMES.md)和我们讨论的形式很接近。它是社区桌面壳，主题覆盖启动器和窗口顶栏，聊天页面仍由酒馆自己管理。值得看的是它如何把三个入口连起来：

- **摆图**：Theme Studio 可以放置图片并实时预览。`theme.json` 中的每个图层有自己的 `id`、素材、位置、锚点、尺寸、偏移、前后关系和显示条件。CSS 可以按 `data-layer` 选中它。
- **写样式**：作者用公开的 `data-part` 和 CSS 变量定位界面，可在实景里指向一个部件、复制定位名。文件格式版本和外观接口版本分开记录。
- **交给用户调**：主题自带 `options`，可声明开关、枚举、滑块、颜色。数值和颜色提供给 CSS 变量，开关和枚举还能控制图层显隐。各主题分别记住用户选择。

**建议优先借两个交互**：在 Chat 预览里点输入框上沿，直接得到 `input.top` 和可复制的选择器；主题作者写完复杂效果后，挑几个参数给普通用户调。前者也方便把准确的位置名交给 Agent。

### 酒馆聊天页里已经有人怎么做

| 一手资料 | 项目做法 | 对我们的启发 |
| --- | --- | --- |
| [SillyTavern 官方 UI Customization](https://docs.sillytavern.app/usage/core-concepts/uicustomization/) | UI 主题可另存、切换、导入导出。自定义 CSS 跟主题切换，临时停用 CSS 的开关独立保存 | 编辑器标明当前在改哪一份源码。保留一键临时停用，方便对照效果 |
| [CSS Snippets 扩展](https://github.com/LenAnderson/SillyTavern-CssSnippets) | CSS 片段可全局启用，也可关联主题或角色／群组聊天 | 将跨方案的 Agent 通用 CSS 与当前方案 CSS 分开。AIO Hub 的绑定止于 Agent |
| [CustomThemeStyleInputs 源码](https://github.com/IceFog72/SillyTavern-CustomThemeStyleInputs/blob/main/index.js) | `generateEntryHTML` 生成控件，`updateCSSVariables` 把值和单位写入页面根节点，`syncSettingsWithConfig` 清理失效值 | 可以沿用声明到控件的映射。我们的编辑预览和主界面可能同时显示两套方案，变量应落在各自的 Chat 根上 |
| [Seeker 主题变量表](https://github.com/seeker24601/SillyTavern-seeker/blob/main/variables.css) | 将宽屏聊天列宽、背景放大、装饰尺寸、表情过渡，以及手机上聊天覆盖立绘时的渐隐分别做成变量 | 同一角色可在宽屏与消息分栏，窄屏退到消息背后。构图断点看实际聊天区宽度，特别是打开右侧栏后 |

## 例子：让「初雪来信」自己提供积雪厚度滑块

[Obsidian Style Settings 的作者说明](https://github.com/community-archive/obsidian-style-settings#readme)允许作者在 CSS 注释里声明设置；[SettingsManager 源码](https://github.com/community-archive/obsidian-style-settings/blob/main/src/SettingsManager.ts)按分组和设置 ID 管理定义，把数值、选项与颜色转换成变量。它和上面桌面壳的区别是元数据放在哪里：前者跟 CSS 文件走，后者随主题清单走。

**首版做法**：预设和方案可声明范围、颜色、开关和下拉选项。编辑器读声明，用户只保存改过的值，渲染器把有效值交给本方案的 CSS。

```yaml
id: first-snow
options:
  - id: depth
    label: 积雪厚度
    type: range
    min: 4
    max: 32
    step: 1
    unit: px
    default: 14
layers:
  - id: snow-cap
    slot: input.top
    name: 积雪
    source: 'preset://chat-snow/snowbank.svg'
    align: center
    vertical: top
    width: '100%'
    fit: fill
css: |
  [data-layer="snow-cap"] {
    height: var(--opt-depth, 14px);
    transform: translateY(3px);
  }
```

用户把厚度调到 20，方案只记 `depth: 20`，这里的 `--opt-depth` 就是 `20px`。点「恢复继承」删除该值，今后作者把默认值从 14 改为 16，用户也会得到 16。若只是想调普通图层高度，直接用通用构图控件；当厚度还要联动阴影、挂件位置、窄屏表现时，才值得单独声明一个主题参数。

**编辑器要能回答“这个值从哪来”**。例如某层的透明度来自预设 80%，角色改成 60%，窄屏变体又降到 25%。选中该层时可以看到「当前 25% · 窄屏规则」，可切换到对应变体编辑。手写 CSS 的最终效果由预览显示，编辑器保留作者原文，避免用解析结果覆盖源码。

## 定位、图层和素材是三件事

- [Mapbox Standard 的 slot](https://docs.mapbox.com/mapbox-gl-js/guides/styles/work-with-layers/) 给外部图层预留稳定插入位置，位置内部允许按 `beforeId` 调序，跨位置由底图决定顺序。对应到 Chat：宿主管 `area.background` 和 `input.top` 的前后关系，作者在 `input.top` 里把雪人排在积雪前面。
- [OBS 的场景与来源](https://docs.obsproject.com/frontends)允许同一来源被多个场景项引用；[场景项 API](https://docs.obsproject.com/reference-scenes)把位置、裁剪、缩放、边界等放在场景项上。对应到 Chat：素材库保存原图，图层保存这次摆放。删除输入框上的挂件只移除这次摆放。
- [Shopify JSON 模板](https://shopify.dev/docs/storefronts/themes/architecture/templates/json-templates)用 ID 索引区块，另有顺序列表；停用的区块仍能编辑。对应到 Chat：改名、排序、暂时隐藏都保留图层身份。源文档可以先用含稳定 ID 的有序数组，覆盖按 ID 寻找目标；IR 再按位置分组。

### 回到仓库里的三个具体位置

| 位置 | 当前组件约束 | 设计建议 |
| --- | --- | --- |
| [输入框上沿](../../src/tools/llm-chat/components/message-input/MessageInput.vue) | 输入框已有毛玻璃伪元素、调整高度热区、上浮提示和分离窗口 | `input.top` 锚在边框上，允许向上画出；操作热区仍归输入框，提示和审批栏位于装饰之上 |
| [消息视口](../../src/tools/llm-chat/components/ChatArea.vue) | 视口包住内部滚动列表，顶栏和输入框有自己的布局 | `transcript.background` 跟视口变高变矮；`area.background` 跨越整个中央区。两者都独立于单条消息的滚动和回收 |
| [右侧起始页](../../src/tools/llm-chat/components/workspace/ChatSidePaneStartPage.vue) | 原立绘是可收缩的 flex 子项，操作区高度优先；短窗时隐藏立绘 | 区分 `pane.bottom` 浮图与 `pane.start.bottom` 占位区。由定位点声明是否参与排版，图层仍用同一构图模型 |

## 跟随预设时如何记住局部修改

[Unity Prefab Variants](https://docs.unity3d.com/6000.0/Documentation/Manual/PrefabVariants.html)用基础对象加局部覆盖保存变体，可以查看和恢复覆盖。[Unused Overrides](https://docs.unity3d.com/6000.0/Documentation/Manual/UnusedOverrides.html) 记录了一个实用细节：目标暂时消失时，覆盖数据保留；目标恢复后可以再次生效。

**建议按基础预设 ID 隔开修改**。例如角色方案「日常」跟随全局，其中手动加的猫与任何基础预设无关，但雪人开关只属于「初雪来信」。

```yaml
base: follow
layers:
  - id: cat
    slot: input.top
    name: 猫
    source: 'agent-asset://self/stickers/cat'
byPreset:
  first-snow:
    values: { depth: 20 }
    layers:
      snowman: { visible: false }
  night-radio:
    layers:
      grid: { opacity: 20 }
```

| 操作 | 生效的内容 |
| --- | --- |
| 使用初雪 | 雪厚 20px、隐藏雪人、显示猫 |
| 切到电台 | 网格透明度 20%、显示猫；初雪的改动留在源文档里 |
| 电台碰巧也有一层叫 `snowman` | 电台自己的图层按原设置展示 |
| 切回初雪 | 恢复 20px 和隐藏雪人 |
| 上游删掉雪人层 | 保留对应修改，其余图层照常显示 |

上例是[设计稿中指定预设示例](chat-appearance.md)向「跟随全局」扩展的写法。指定与跟随共用 `byPreset`，避免日后切换继承模式还要搬数据。定位继承层用「来源预设 ID + 层 ID」，重命名只改显示名；手写 CSS 可结合 `data-source` 和 `data-layer` 精确选择。ID 应随同一预设升级保留，新建副本取得新身份。

**指定的基础预设被删除**与**整个角色方案丢失**要分开处理。建议先显示应用基础外观和角色自有图层，在编辑器里提供重新指定入口。若用户主动复制为独立方案，则需要同时处理预设素材归属，单独复制图层 JSON 仍会引用原包。

## IR 的边界：保留下一次编辑还需要的信息

[GrapesJS 的存储指南](https://grapesjs.com/docs/modules/Storage.html)明确区分可恢复编辑的项目 JSON 与导出的 HTML/CSS。[Vega-Lite 编译入口](https://github.com/vega/vega-lite/blob/main/src/compile/compile.ts)展示了另一半：把输入规格规范化、构建中间模型，再组装为渲染端消费的规格。两个项目合起来说明了为什么值得把编辑和绘制拆开。

| 作者操作 | 源文档 | IR / 窗口运行时 |
| --- | --- | --- |
| 把雪人拖到左边 | 保留锚点和响应式表达式，微调写到当前编辑层 | 重新得到有效构图 |
| 在 CSS 里增加 `@container` | 存原始源码、来源和作用范围 | 交给窗口的 CSS 引擎求值 |
| 角色开始思考 | 沿用已保存的状态规则 | 匹配图层变体，替换引用的资产 |
| 将输入框分离 | 仍是同一个 `input.top` | 新窗口解析素材 URL、宽度和裁剪；只实例化该窗口拥有的位置 |
| 保存后再编辑 | 保留 ID、继承、显式覆盖、参数声明与注释 | 从源文档重建，窗口临时值随窗口释放 |

[Design Tokens Resolver 2025.10](https://www.designtokens.org/tr/2025.10/resolver/) 用有序来源和条件上下文组合值，冲突时后者胜出。可以借用这条规则处理结构化变体：以有效基础构图为起点，按声明顺序应用所有匹配项，只覆盖写出的字段。思考态改图片、窄屏改透明度可以同时生效。状态退出时从基础值重算，避免沿用上一帧的偏移。这里借鉴的是合并规则，Chat 图层仍有自己的格式。

### CSS 层叠要单独处理

[CSS Cascade 5](https://www.w3.org/TR/css-cascade-5/#layer-order) 规定同一来源的普通声明中，未分层样式优先于显式层；重要声明的层顺序又会反转。把新主题统统包进 `@layer`，可能让现有 Vue 组件里的普通规则盖住整套主题。[现有全局 CSS 覆盖](../../src/composables/useCssOverrides.ts)还会把样式放在 `body` 末尾，应与角色样式的生命周期分开。

建议把「结构化合并后的属性」和「浏览器最终绘制的值」分开描述。前者有明确覆盖顺序，后者遵循 CSS。普通构图可输出低权重规则和变量，给作者留出覆盖入口。外部角色包的样式还涉及远程资源、遮挡操作按钮等问题，预览范围、启用方式以及允许访问的资源留待专门决策。

## 伙伴旁查：画布编辑与状态联动

咕咕补充了 Home Assistant、WordPress 和前端工具选型。以下按上游源码和仓库现状交叉核对，设计取舍见[主稿](chat-appearance.md)。

### Home Assistant：拖拽的写回边界

[Picture Elements](https://www.home-assistant.io/dashboards/picture-elements/) 允许图片跟随实体状态换图或改变滤镜，文档中有单张图片切换亮度的例子。对 AIO 最有用的是两处编辑器源码：

- [锚点判定与位置写回](https://github.com/home-assistant/frontend/blob/bfc80fe1cfdddbd3919517c039ad8cc50dd23e7f/src/panels/lovelace/cards/picture-elements/movable-element.ts#L16-L108)：支持百分比与无单位的零，沿用原来选择的左边或右边。像素值、`calc()`、同轴两端约束等布局保留原配置，编辑器放弃直接改写。AIO 将微调量保存在 `dx`、`dy`。
- [预览手势控制](https://github.com/home-assistant/frontend/blob/bfc80fe1cfdddbd3919517c039ad8cc50dd23e7f/src/panels/lovelace/cards/picture-elements/editor-preview-controller.ts#L204-L361)：超过画面面积一半的图层须先选中才能拖；移动时临时更新 DOM，松手时核对锚点再提交。旧锚点失效时撤回预览。这里检查的是锚点，其他配置变化可以另行处理。

仓库里，[Chat store](../../src/tools/llm-chat/stores/llmChatStore.ts) 已有当前分支生成节点、等待审批和活动路径。侧栏原有的“只有默认图就直接返回待机”是针对选图的优化。若直接拿它给所有装饰提供状态，只有一张图的主题就会失去思考和工具调用效果。活动信号应从 Chat 取，切图延时留给需要它的图层。

### WordPress：比较基础值和用户修改

[Global Styles 架构](https://developer.wordpress.org/block-editor/explanations/architecture/styles/) 将核心、主题和用户的结构化数据合并后生成样式。[wp_get_global_styles](https://developer.wordpress.org/reference/functions/wp_get_global_styles/) 允许按路径读取 `base`（核心与主题）或 `all`（含用户修改）。这能回答“用户修改前后有什么区别”。逐字段说明哪条变体生效，以及恢复继承要删除哪个字段，是 AIO 额外提出的编辑需求。可以在选中属性时再生成说明。

### 候选工具和适用条件

| 需求 | 候选方案 | 需要比较的具体问题 |
| --- | --- | --- |
| 在真实 Chat DOM 上编辑 | [Moveable](https://daybrush.com/moveable/release/latest/doc/) 或 [Interact.js](https://interactjs.io/) | 需要现成旋转、缩放和吸附手柄时试前者；自绘手柄时比较后者与现有[拖动构图](../../src/appearance/AppearanceLayer.vue)。重点看缩放预览、右锚点与镜像后的方向 |
| CSS 中的逻辑资源地址 | [CSS Tree 解析选项](https://github.com/csstree/csstree/blob/master/docs/parsing.md#parsecustomproperty) | `parseCustomProperty` 默认关闭，自定义属性值和 `var()` 回退可能只留下原始文本。试用时带上多重背景、变量、回退和注释。只在渲染副本解析和替换，保存作者原文 |
| 主题选项、状态与历史 | [项目依赖](../../package.json)已有 CodeMirror 的 CSS、JSON、YAML 支持及 `js-yaml`、`fast-json-patch`、`jsondiffpatch` | 先比较可复用能力。撤销应一次对应一个手势，跨预设的长期覆盖仍按图层身份记录，避免持久化指向数组下标的编辑补丁 |

## 2026-12-24 实测取舍

在 Chromium 148 的同一缩放画布中，给图层设置右锚点、镜像、`calc()` 定位和 `clamp()` 宽度。预览按 0.5 倍显示，向左拖 10 个屏幕像素，三种实现均得到 `dx: -20`，松手时提交一次。容器改为 400、800、1200、1400px 时仍保留原表达式。

| 方案 | 试验入口打包后 gzip | 相对原生增量 |
| --- | ---: | ---: |
| Pointer Events | 732 B | — |
| Interact.js 1.10.29 | 30,804 B | 30,072 B |
| Moveable 0.53.0 | 81,854 B | 81,122 B |

这里只比较独立试验入口。当前需求是拖动和滚轮缩放，采用[原生指针捕获](../../src/appearance/AppearanceLayer.vue)。在 Electron 的实际编辑器里，0.664 倍画布左移 26px、上移 5px，松手前表单仍为 0，松手后为 `(-39, -8)`。

CSS 资源替换对比了 Lezer、CSS Tree 和 `@csstools/css-tokenizer`。样例中 Lezer 漏掉 `var()` 回退，CSS Tree 对自定义属性和转义地址还需补充处理。选用 [tokenizer](../../src/appearance/cssResources.ts)，按 token 偏移替换渲染副本中的逻辑 URL。多层背景、变量、字符串、注释、转义和缺图的行为见[用例](../../src/appearance/cssResources.test.ts)。

分离窗口还暴露了一个 CSS 细节：把 `.chat-input` 自身作为 `@scope` 根时，普通 `.chat-input` 选择器无法命中根节点。现在作用域从宿主的父元素开始，在同级元素、其他预览和应用弹层前截止。分离输入框中已复测积雪、配色、圆角和角色切换。
