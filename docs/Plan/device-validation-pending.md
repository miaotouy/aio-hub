# 设备待验证清单

整理日期：2026-12-04。这里集中维护已实现功能在真实宿主、候选安装包和移动设备上的剩余验收。设备就绪后按场景执行，完成一项就记录结果；发现需要改代码的问题，再交回所属专项。

现有证据范围：Windows／Linux 双桌面的共享 Bun 后台、网络和安装资源已有运行记录；Windows Electron 本地签名跨版本升级已验证，升级后页面存储的实时 API 读回仍待补。Android AVD 已覆盖资产、附件、媒体、富文本和恢复链路；Android 11 真机的验证台记录仅覆盖当时的平台文件与 SQLite 场景。

## 桌面端

以下各项均为待验证。已有开发窗口或本地样例结果随场景注明，验收使用对应宿主的候选包与隔离数据。

| 场景 | 设备或环境 | 待执行操作与结果判据 | 实现与操作入口 |
| --- | --- | --- | --- |
| 外部智能体工作台 | Windows 商店版 Codex Desktop；已登录的 Antigravity IDE 和可用的 Gemini API | 商店版提供可连接的会话所有者后，复验未打开会话唤醒、新建会话可见性和工作台审批。以 `modelProvider: gemini` 和启动环境中的 `GEMINI_API_KEY` 从工作台完成云端首轮与同一会话续聊，再在已登录的 Antigravity IDE 打开相同项目，检查能否找到 CLI 和工作台已有的会话。 | [工作台实施计划](./external-agent-workbench.md#1-验证基线) |
| JEV 审批 | 可用的真实 JEV 渠道与桌面宿主 | 用合成请求核对自动裁决及审计，再对照渠道网络故障下的转人工与后续结算。已有真实模型单次评分、模拟端点故障和部分宿主执行记录。 | [审批架构](../architecture/tool-approval-arbitration.md)、[后续事项](./tool-approval-followups.md) |
| 安装与正式更新 | Windows／Linux／macOS；Tauri、Electron 对应候选包 | 安装、启动、覆盖升级、资源修复、卸载与协议关联；核对正式签名、更新渠道可达性、升级后配置与数据，以及页面存储 API 读回。 | [更新发布指南](../guide/release-updater.md)、[Electron 开发](../guide/electron-development.md) |
| macOS 共享后台 | macOS x64／arm64；Tauri、Electron | Bun／Worker 就绪、ping、虚拟候选解析、模型／向量／决策／列表请求、刷新重连和退出回收；核对包内资源布局及升级覆盖。双架构资源准备已有记录，实机运行待验。 | [后台服务](../../src/backend/README.md)、[平台隔离层](../architecture/platform-bridge-architecture.md) |
| macOS 网络 | 同上；可用测试渠道与代理环境 | 对照直连、系统代理／PAC、自定义 HTTP(S)／SOCKS、TLS 严格／放宽、上传、流式取消、虚拟回退与 Inspector 归因。 | [执行路由](../architecture/llm-execution-routing.md)、[Electron 网络](../guide/electron-development.md) |
| 后台生命周期 | 各桌面系统实际会话 | 所有窗口销毁后重开；系统注销／关机；退出后恢复；后台任务完成通知。检查后台任务与窗口重连结果。 | [后台交付边界](./chat-agent-tool-runtime-backend-rebuild.md)、[聊天架构](../../src/tools/llm-chat/ARCHITECTURE.md) |
| 首次配置到开聊 | 全新隔离配置；Tauri、Electron | 从表单创建渠道和模型、绑定 Agent 与工具、首次发送、处理审批；刷新并重开会话，确认配置、节点与审批结果。旧记录已覆盖窗口客户端驱动，完整表单旅程待补。 | [渠道与模型](../user-guide/settings/llm-service.md)、[Agent 架构](../../src/tools/agent-manager/ARCHITECTURE.md) |
| 历史升级与用户档案 | 已发布版本的隔离数据与候选包 | Agent／User Profile 多档案迁移、部分失败后重试、重复启动与首载选择；升级引导中断恢复与最终状态。 | [升级架构](../architecture/upgrade-and-platform-architecture.md)、[聊天持久化](../../src/tools/llm-chat/docs/architecture/data-persistence.md) |
| 会话恢复 | 真实进程、Windows 文件系统与多窗口 | 进程中止恢复、Worker 运行中重启、多会话按需读取、文件占用及多窗竞争；分支操作、搜索定位和会话重开。 | [聊天持久化](../../src/tools/llm-chat/docs/architecture/data-persistence.md)、[搜索架构](../../src/tools/llm-chat/docs/architecture/search-system.md) |
| Knowledge | 真实 Tauri；其他系统对应候选包 | Agent 主动查询、显式引用、文件／目录摄取、重建恢复、研究任务完成／取消；补 Explorer 实际文件拖放。已有分阶段运行记录，固定 WDIO 跨模块全链路回归仍待补齐，作为正式版前验收。 | [模块架构](../../src/tools/knowledge-base/ARCHITECTURE.md)、[产品契约](../../src/tools/knowledge-base/docs/Plan/knowledge-base-product-interaction-design.md) |
| Recall | 已发布版本隔离数据；对应平台候选包 | 迁移、失败恢复、重启幂等与迁移后检索；覆盖已有集合时的二次确认。 | [迁移与检索计划](../../src/tools/recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md) |
| 插件与 Sidecar | 候选主程序与匹配平台插件 | 安装、握手、一次作业、取消与重载；JavaScript 聊天插件启停后检查处理器与设置贡献，修改配置后重开并核对预览、正式请求和日志。 | [Sidecar 指南](../guide/plugins/sidecar-plugin.md)、[Chat 插件指南](../guide/llm-chat-plugin-guide.md) |
| 外部模型元数据 | 真实桌面设置页；可访问两个数据源 | 按来源筛选，分别手动更新 models.dev／LiteLLM；启停来源后核对规则列表与持久化；显式刷新模型后检查限制、价格及用户自填值。 | [模型元数据](../architecture/model-metadata-system.md#外部元数据源) |
| 模型协议偏好 | 实际支持多协议的测试渠道 | 对照自动选择、固定协议与恢复自动；确认实际上游原生转发和字段保真。已有桌面界面与请求构造验证，真实上游对照待补。 | [执行路由](../architecture/llm-execution-routing.md) |
| Embedding 测试场 | 真实桌面窗口与可用向量模型 | A/B 对比、1:N 排序、多模型结果和阈值校准；切换模型后的缓存隔离、检索阈值与错误恢复。 | [模块架构](../../src/tools/embedding-playground/ARCHITECTURE.md) |
| 转写与 OCR | 可用 ASR／VLM／OCR；混合 DPI、缺少系统 OCR 的环境 | OCR／VLM 模式与插件选择、实际识别、取消及错误反馈；音视频和视频 VLM 链路。 | [转写架构](../../src/tools/transcription/ARCHITECTURE.md)、[OCR 接入剩余开发](../../src/tools/transcription/docs/Plan/introduce-ocr-engine.md) |
| 媒体生成输入区 | 桌面窗口与可用的真实媒体生成渠道 | 收起侧栏，经底栏切换媒体类型与模型、设置规格和上下文后提交。核对请求使用界面所选参数，并显示实际生成结果。侧栏收起后的配置流程已在隔离实例走查。 | [输入区架构](../../src/tools/media-generator/ARCHITECTURE.md#输入工作区与功能面板) |
| 文件与 Git 工作台 | 各平台真实文件、仓库和外部认证 | 文件读取／编辑／保存；目录搜索、清理、查重、符号链接移动；旧 Office 的可用转换引擎；Git 提交、改写、stash 往返和认证；画布差异／提交。 | [Electron 领域接线](../guide/electron-development.md)、[文件操作器](../../src/tools/aio-file-operator/ARCHITECTURE.md)、[画布](../../src/tools/web-canvas/ARCHITECTURE.md) |
| 系统与受管网页 | macOS／Linux 对应桌面环境 | 系统指标、可选 GPU 降级、格式化引擎查找与退出；macOS 受管浏览能力、系统代理及凭据服务，Linux 按实际问题复验。macOS 受管页面能力当前保持关闭，开放前先确认实现范围。 | [系统脉搏](../../src/tools/system-pulse/ARCHITECTURE.md)、[网页蒸馏室](../../src/tools/web-distillery/ARCHITECTURE.md) |
| 壁纸探测 | macOS、GNOME、KDE | 系统 API 返回路径、多屏结果、文件定位、预览失败；macOS 自动化权限拒绝；GNOME 明暗主题；KDE 配置与第三方壁纸差异。 | [壁纸探测架构](../../src/tools/wallpaper-detector/ARCHITECTURE.md) |
| 中心坐标取点 | Windows 真实 Tauri 与目标窗口 | 标定原点，分别验证四象限及极坐标点击；前台／后台各执行一次，缩放窗口后核对原点跟随。雷达预览仍为后续功能候选。 | [窗口自动化架构](../../src/tools/window-automator/ARCHITECTURE.md) |
| 原生窗口与媒体 | 实际打包窗口与多显示器环境 | 本地音视频分段读取和进度拖动；标题栏拖动、窗口缩放、外部文件落点、原生选择／另存为／取消；分离输入窗操作面板的替换、折叠、关闭与滚动。 | [本地媒体](../architecture/local-media-playback.md)、[聊天界面](../../src/tools/llm-chat/docs/architecture/chat-area-ui.md) |
| 其余工作台交互 | 桌面隔离实例 | Key 慢请求停止／关闭后的归属；OCR 保存失败重试；Agent 覆盖导入、拖放与取消；分支导出和导出取消；工具启停、任务中心审批／取消、子 Agent 完整派发与父会话投递；素材重入／删除、Skill／用户档案二次编辑、世界书条目编辑和语义检索、网页抓取中取消。 | [开发控制指南](../guide/dev-control.md)、[工具总览](../architecture/tools-architecture-overview.md) |

## Android 真机

AVD 的日常回归继续使用[现有 runner](../../mobile/docs/architecture/mobile-android-avd-e2e.md)。下面集中记录真机上仍需补齐的结果。

| 场景 | 待执行操作与结果判据 | 实现入口 |
| --- | --- | --- |
| 主题文字与底部避让（2026-12-10） | 深浅主题下核对聊天元信息、富文本测试页和验证台文字；打开预设选择／模型获取弹层，核对底部安全区；日志页唤起和收起键盘，核对操作栏 padding。此次修复已补常用文字映射、修正安全区引用与键盘选择器，Android／iOS 实机结果待补。 | [主题样式](../../mobile/src/assets/styles/theme.css)、[移动 UI 规范](../guide/mobile-ui-design-spec.md) |
| 验证台补充场景 | Android 首轮真机报告已通过。补真机大文件分块吞吐、中断后重开续读、云端离线与取消、预览自然失效，导出包含设备信息的报告。 | [设备内验证台](../../mobile/src/tools/ui-tester/views/UiTesterView.vue) |
| 资产与系统文件 | 通过正式选择器导入，Rust 直读系统 URI 并流式入库；预览、导出、分享、删除影响及重启恢复；实际低存储、授权变化和相机 Activity 的成功／取消／失败。 | [资产管理器](../../mobile/src/tools/asset-manager/ARCHITECTURE.md) |
| 聊天与 SQLite | 正式附件发送、流式回复、重启恢复；使用可用真实上游复验 `ManagedAssetRef` 附件请求；搜索及非当前分支定位；消息／会话删除后的 usage 投递；中断恢复与重复投递。 | [聊天架构](../../mobile/src/tools/llm-chat/ARCHITECTURE.md) |
| 聊天基线内存 | 2026-12-09 签名基线优化：连续切换超过 8 个长会话，回到冷会话编辑、删除分支和附件，保存后重开核对；同时验证保存中切换及失败重试。单测与移动构建已通过，真机内存往返数据待补。 | [IO 与内存优化](data-io-storage-memory-investigation.md) |
| 图片、视频、音频 | 多指缩放、平移、下拉关闭、图集切换与宿主滚动冲突；原生全屏／应用内回退、系统返回、旋转、分屏、安全区、动态字体；长视频拖动、扬声器输出、快速切换及资源回收。 | [资产媒体入口](../../mobile/src/tools/asset-manager/ARCHITECTURE.md)、[富文本](../../mobile/src/tools/rich-text-renderer/ARCHITECTURE.md) |
| 长消息与 Token | 记录首次／再次计数、100 条消息批量计数、长文本与流式输入的交互、峰值内存、旧结果丢弃及失败后的估算状态；根据设备数据判断是否需要进一步优化。 | [聊天管线](../../mobile/src/tools/llm-chat/ARCHITECTURE.md)、[Token 命令](../../mobile/src-tauri/src/token_counting.rs) |
| Agent 与注入配置 | 用系统选择器导入桌面默认双角色 ZIP／PNG，重启核对当前及历史头像、同名素材和多本世界书；分段编辑预设并重开，核对思考段、正文顺序及实际请求。原生预设编辑器选择最后 User／Assistant／任意消息的前后位置和权重，保存重开；上下文预览与发送结果一致；检查协议偏好的移动端原生配置入口。 | [注入契约](../../src/tools/llm-chat/docs/architecture/context-processors/injection-assembler.md)、[移动 Agent](../../mobile/src/tools/agent-manager/ARCHITECTURE.md) |

## iOS

当前缺少完整编译与真机结果。取得 macOS 构建环境和 iOS 设备后，按以下顺序补齐平台结论。

| 场景 | 待执行操作与结果判据 | 实现入口 |
| --- | --- | --- |
| 构建、安装与验证台 | 构建并安装设备包，应用内执行平台文件与 SQLite 固定场景，包括大文件分块读取和中断后重开续读，导出 schema `1.0` JSON 报告。 | [设备内验证台](../../mobile/src/tools/ui-tester/views/UiTesterView.vue)、[移动构建](../guide/mobile-build.md) |
| 文件与资产 | security-scoped URL、系统文件选择与取消、Rust 流式导入、应用沙箱、重启后授权及导出；核对分享／相机入口的平台支持状态。 | [资产管理器](../../mobile/src/tools/asset-manager/ARCHITECTURE.md) |
| SQLite 与聊天 | 数据库重开、事务中断恢复、FTS5 trigram 与短查询回退、消息树和未知 metadata 往返、附件 usage outbox、迁移与重启幂等。 | [聊天存储](../../mobile/src/tools/llm-chat/ARCHITECTURE.md) |
| 预览与媒体 | scheme、HEAD／Range／CORS、token 到期及撤销；图片手势、音视频解码／播放、全屏、系统返回、方向、安全区、设备音频和前后台切换。 | [资产预览](../../mobile/src/tools/asset-manager/ARCHITECTURE.md) |
| Token 与原生编辑 | 计数与长消息性能、应用前后台恢复；Agent 预设动态锚点、协议偏好编辑及实际请求。 | [聊天架构](../../mobile/src/tools/llm-chat/ARCHITECTURE.md)、[模型路由](../../mobile/src/tools/llm-api/ARCHITECTURE.md) |

## 记录方式

执行后在对应行标明通过、部分通过或失败，补充日期、设备／系统／架构、应用版本、宿主、实际操作及证据位置。失败写出复现步骤与后续处理入口；通过项的稳定平台差异同步到模块架构，再从待验证表移除。历史施工与逐次验收过程可从 Git 历史查阅。
