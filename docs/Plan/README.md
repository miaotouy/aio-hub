# 桌面端计划总览与待做清单

> 状态：现行桌面端计划入口
>
> 最近盘点：2026-08-26
>
> 最近修订：2026-10-19，虚拟渠道首期组合及下游逻辑绑定迁移已落地，继续推进专用操作与重试策略收口。
>
> 范围：根目录跨模块计划与 `src/tools/*/docs/Plan/`；移动端和独立插件仅在构成桌面任务依赖时列入

## 1. 维护规则

- 本文只维护跨模块优先级、依赖和权威入口；详细验收以对应模块计划为准。
- `docs/Plan/` 只保留待实施、待收口、候选或仍有长期决策价值的文档。
- 施工完成后，将稳定契约写入架构、指南或源码附近文档；没有剩余待办的施工记录不再进入当前执行顺序，可直接删除并由 Git 保留历史，或在仍有复盘价值时明确标记“已完成”并只作为完成记录保留。
- Review 文档不长期并列：未解决问题合并回主计划，已解决问题只保留必要结论。
- 新的跨模块计划放在本目录；单工具计划放在 `src/tools/{toolId}/docs/Plan/`。
- 没有活动计划的工具保持现状，不因盘点自动产生重构任务。
- 执行优先级、专项正式版前检查和具体版本的风险登记是三个不同维度：进入 P0 或仍有未完成检查项，不意味着阻断当前 Alpha；仅在真实运行中出现数据损坏、无法安装/启动/升级或核心能力不可用时按最高优先级修复。

状态口径：

| 状态   | 含义                                               |
| ------ | -------------------------------------------------- |
| 待收口 | 主体代码已落地，只缺真实运行态、迁移或正式版前检查 |
| 待实施 | 方案已明确，可以按计划开工                         |
| 候选   | 调查或 RFC 已存在，尚未进入承诺施工队列            |
| 按需   | 需要数据、平台或排期触发的优化项                   |
| 活动   | 模块有多个不同状态的现行计划，以模块索引为准       |

发布检查口径：

| 层级             | 含义                                                                                                            | 版本处理                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Alpha 风险登记   | 数据损坏、安全/隐私、不可控资源消耗、无法安装/启动/升级、核心能力不可试用或产物兼容声明失真等需要优先修复的问题 | 作为 bug 优先修复并记录影响与恢复方式；不以“补齐完整证据矩阵”的形式阻断预发布 |
| Alpha 可接受风险 | 已知的中低风险问题，影响有限且可绕过、重试或恢复                                                                | 记录影响、恢复方式和目标版本后可随 Alpha 发布                                 |
| 正式版前检查清单 | 面向普通用户稳定发布所需的完整体验、迁移、可靠性、兼容、平台矩阵及尚未补齐的完整证据                            | 最迟在不带预发布标识的正式版前关闭                                            |

风险等级按严重度、暴露概率和可恢复性判断。缺少某项测试不自动阻断 Alpha；只有当问题在真实运行中复现、造成数据损坏、无法安装/启动/升级或核心能力不可用时，才按最高优先级修复。P0 表示应优先处理的发布安全或专项收口工作，不等于 Alpha 发布阻断清单。口径见上表。

## 2. 当前执行顺序

优先处理真实高风险数据/资源问题和会破坏启动的回归，再处理专项正式版前检查与共享基础设施，最后扩展产品能力。同一优先级内按编号执行；专项剩余项均属正式版前检查，可与 Alpha 反馈周期并行。

### P0：发布安全与专项正式版前检查（按版本分层）

- [ ] **D-P0-01 Knowledge 正式版前检查**：代码与阶段自动化已完成，剩余真实 Tauri 下的 Agent 主动查询、显式引用、文件/目录摄取、重建恢复、研究成功/取消回归（`P5-T06` / `P5-GATE`）不阻断 Alpha，作为 `0.7.0` 正式版前检查；若真实运行中出现数据损坏、权限越界、不可恢复重建或核心路径不可用，按最高优先级 bug 修复。详见 [Knowledge 施工清单](../../src/tools/knowledge-base/docs/Plan/knowledge-base-implementation-checklist.md)。
- [ ] **D-P0-02 Recall 迁移正式版前检查**：施工与迁移本体（Phase 0–6、确认式旧目录迁移、版本化迁移基线 fixture）已完成并进入 `v0.7.0-alpha` 主开发线，不阻断 Alpha。剩余项均属正式版前检查：干净工作区全量工程检查、`recall-release-migration` 具名迁移 E2E、真实发布版本 appData 迁移与重启幂等、Recall/Agent/Knowledge 合并报告、发布二进制 smoke test。详见 [Recall 检索管线计划](../../src/tools/recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md)。
- [ ] **D-P0-03 Agent / User Profile 迁移收口**：两项解耦已随 `v0.6.6-r.1` 发布；补 Agent 部分迁移恢复、递归校验、重复启动与真实升级证据，以及 User Profile 多档案迁移恢复、幂等和首载设置一致性测试。这些完整证据作为 `0.7.0` 正式版前检查，不阻断 Alpha；若出现破坏用户数据或阻断启动的回归，按最高优先级 bug 修复。详见 [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md)。
- [ ] **D-P0-04 Agent 目录搜索专项收口**：主仓资源预算、按请求取消、超时传播、总并发与 `searchId` 隔离已经实施，并已通过 LLM/VCP 普通搜索和 2 GiB 宽范围资源止损的真实 dev/Tauri 验收；并发 `busy`、服务端取消、节点断线 abort、CPU/线程/UI 响应完整基准及 VCPToolBox 上游集成作为正式版前检查，不阻断 Alpha；若出现资源失控或替换误写回归，按最高优先级 bug 修复。详见 [目录搜索资源占用调查与加固计划](../../src/tools/dir-search/docs/Plan/agent-search-resource-safety-investigation.md)。
- [ ] **D-P0-05 Guided Flow 正式版前检查**：补进程中断恢复、部分主数据失败重试、可溯源旧正式版本 fixture 和发布候选安装包 smoke test；均属正式版前检查，不阻断 Alpha。若出现造成数据破坏或升级阻断且不可恢复的路径，按最高优先级 bug 修复。
- [ ] **D-P0-06 0.7 Alpha 1 分层发布收口**：冻结 Alpha 范围，登记并优先修复数据、安全、隐私、资源、安装启动升级和产物一致性风险；用发布候选主应用与插件完成 Sidecar API v3 最小兼容主路径，人工核对 Alpha 发布说明并登记可接受风险。系统性 UI 打磨、完整升级说明信息架构和长尾联合验收进入 `0.7.0` 正式版前检查。Sidecar API v3 稳定契约见 [插件开发指南](../guide/plugins/index.md)。
- [ ] **D-P0-07 LLM Chat 会话持久化专项验收**：Phase 0 至 Phase 2 的单写者协调、Rust 原子替换、备份恢复、坏文件隔离和非阻塞重建已经实施；真实进程中止、Windows 文件占用和多 WebView 竞争的完整矩阵作为 `0.7.0` 正式版前检查，不阻断 Alpha；若出现会话损坏、丢失或启动阻断，按最高优先级 bug 修复。已落地能力与验收矩阵见 [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md)。

### P1：共享基础设施

渠道管理已按 [虚拟渠道组合与统一模型回退方案](./llm-virtual-channel-investigation.md) 落地首期组合入口、共享主备执行和下游绑定调整；后续扩展媒体等专用操作并统一物理渠道重试预算。

- [ ] **D-P1-01 模型元数据 v3**：共享纯核心、v3 Store 与迁移、模型物化、内置目录自动更新/刷新预览及移动端共享物化已实施；剩移动端目录管理 UI 与真实桌面/移动运行态验收，状态为待收口。详见 [模型元数据优化计划](./model-metadata-system-optimization-plan.md)。
- [ ] **D-P1-02 原生工具调用闭环**：渠道工具处理声明、Azure 与 Provider Adapter A1–A3 修补及相关契约/诊断已完成；`llm-chat` 原生工具检测、审批、执行、结果续轮和 replay state 后置至下一版本周期。详见 [原生工具调用计划](./native-tool-calling-adapter-and-orchestration-plan.md)。
- [ ] **D-P1-03 LLM Chat 插件扩展验收**：在真实 Tauri 中验证启停、设置注入、配置持久化、上下文改写和日志。详见 [上下文管道扩展测试计划](../../src/tools/llm-chat/docs/Plan/pipeline-extension-test-plan.md)。
- [ ] **D-P1-04 后台会话服务**：先实现无 UI 的后台会话执行 API 和取消/等待语义，多窗口 UI 后排。详见 [多会话状态与未来规划](../../src/tools/llm-chat/docs/Plan/multi-session-status.md)。
- [ ] **D-P1-05 虚拟渠道组合与统一模型回退**：实施用户显式配置的成员、逻辑模型映射及主备执行，将候选选择与重试预算收口渠道管理；随后移除子代理等下游的隐式替换和全局渠道兜底。详见 [实施方案](./llm-virtual-channel-investigation.md)。

### P2：产品能力与性能

- [ ] **D-P2-01 批量文件翻译 Phase 1**：先交付可靠纯文本批量、预检、受控并发、安全写出、中止和失败重试。详见 [批量文件翻译方案](../../src/tools/translator/docs/Plan/batch-files-translation-design.md)。
- [ ] **D-P2-02 Rich Text Renderer 基准与低风险修补**：先记录固定样例基线，再决定增量扫描、调度背压和重型节点策略。详见 [性能优化调查](../../src/tools/rich-text-renderer/docs/Plan/performance-optimization-investigation.md)。
- [ ] **D-P2-03 分词器远端下载**：实施 Token Calculator Phase 5，包括下载源、校验、缓存、版本与失败恢复。详见 [分词器资产注册表方案](../../src/tools/token-calculator/docs/Plan/分词器资产注册表方案.md)。
- [ ] **D-P2-04 会话树大图扩展**：仅在 100+ 节点基准证明需要后，再评估显式修订号和可见元素渲染。详见 [会话树性能调查](../../src/tools/llm-chat/docs/Plan/tree-graph-performance-investigation.md)。
- [ ] **D-P2-05 Web Distillery 身份卡增强**：先确认域名自动推荐与现代码差异；文件级整体加密仅作可选增强。详见 [身份卡片规划](../../src/tools/web-distillery/docs/Plan/identity-card-feature-plan.md)。
- [ ] **D-P2-06 AI 小说工作台垂直切片**：在 Knowledge/Recall 主线稳定后，验证项目、正文、事实状态、证据追踪和可回退修改的最小闭环。详见 [AI 小说模块调查](./ai-novel-studio-investigation.md)。
- [ ] **D-P2-07 MiniMax Music 工作流验收**：补 provider/模型能力测试、两步翻唱 workflow 单测和真实音频入库验收。详见 [Media Generator 计划索引](../../src/tools/media-generator/docs/Plan/README.md)。
- [ ] **D-P2-08 前端构建边界收口**：2026-10-31 首批 Monaco 按需加载、撤除编辑器粗分组与聊天工厂注入已实施，最终输出复算入口静态 JS 减少约 37.2%；第二批薄宿主/面板按需加载与 Monaco 0.57.0 已实施，入口较首批再减少约 15.1%；第三批窗口根拆分与静态组件路由修复完成，四类真实窗口验证通过，主窗口完整集合再减少约 15 KB。详见 [前端 Chunk 治理计划](./frontend-chunk-size-investigation.md)。
- [ ] **D-P2-09 Embedding Playground 交互与结果验收**：多模型竞技场、阈值校准和重构主体已经实施；补极简 A/B、多模型结果一致性、错误态和核心交互的真实验收。详见 [Embedding 测试场重构计划](../../src/tools/embedding-playground/docs/Plan/refactoring-plan.md)。

### P3：平台验证与观察项

- [ ] **D-P3-01 壁纸探测跨平台真机验证**：在 macOS、GNOME、KDE 核对系统 API、权限拒绝、路径解析和定位行为。详见 [壁纸探测器计划](../../src/tools/wallpaper-detector/docs/Plan/wallpaper-detector-plan.md)。
- [ ] **D-P3-02 Provider 共享运行态观测**：记录真实 Tauri WebView 性能；Android/iOS 真机验收属于移动端队列，不阻塞桌面已完成代码。
- [ ] **D-P3-03 Transcription OCR 行为验收**：图片 VLM/OCR 配置、设置联动和引擎分流已经实施；补 OCR/VLM 行为、错误回退和真实运行验证。详见 [引入本地 OCR 引擎计划](../../src/tools/transcription/docs/Plan/introduce-ocr-engine.md)。
- [ ] **Electron Linux 兼容性跟进**：合并 Ubuntu 原检出工作，修复 Electron 测试的跨平台缺口，并完成 Windows/Ubuntu 双端构建与运行验证。详见 [跟进清单](./electron-linux-compatibility-followup.md)。

## 3. 关键依赖

| 上游                              | 下游                   | 原因                                              |
| --------------------------------- | ---------------------- | ------------------------------------------------- |
| D-P1-01 模型元数据 v3             | D-P1-02 原生工具调用   | 工具能力需要稳定的模型能力与 API family 来源      |
| D-P0-01 Knowledge、D-P0-02 Recall | D-P2-06 小说垂直切片   | 小说工作台依赖稳定检索、来源追踪、迁移与恢复      |
| D-P2-02 富文本基准                | D-P2-04 会话树大图扩展 | 先用可重复数据区分渲染器和树图成本                |
| D-P1-04 后台会话服务              | 多窗口 UI / SubAgent   | 先稳定 session 级执行与生命周期，再增加 UI 消费方 |

## 4. 根目录计划台账

| 文档                                                                               | 状态   | 下一动作                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| [前端 Chunk 治理](./frontend-chunk-size-investigation.md)                          | 按需   | D-P2-08，编辑器按需加载与工厂注入已实施；薄宿主/面板按需加载再减入口约 15.1%；Monaco 0.57 升级、窗口根拆分及四类真实窗口验证完成             |
| [LLM 聚合渠道与模型路由](./llm-aggregate-channel-routing-investigation.md)         | 待实施 | Phase 0–4 已实施；仅剩 Phase 5 多能力路由与高级兼容，按需排期                                                                                |
| [模型元数据系统优化](./model-metadata-system-optimization-plan.md)                 | 待收口 | 批次 1–4、批次 5 第一部分与内置目录自动更新收口已完成；剩移动端目录管理 UI 与真实运行态验收                                                  |
| [原生工具调用与编排](./native-tool-calling-adapter-and-orchestration-plan.md)      | 待实施 | D-P1-02，Adapter 修补已完成；下一版本周期实施 `llm-chat` 原生编排工作线二                                                                    |
| [AI 小说专精模块调查](./ai-novel-studio-investigation.md)                          | 候选   | D-P2-06，Knowledge/Recall 主线稳定后做垂直切片验证                                                                                           |
| [Web Canvas 演示稿生成与预览增强](./canvas-presentation-generation-plan.md)        | 候选   | 平替 Open Design：slide-deck 模板、元素/日志投喂 chat、F12 DevTools、平铺视图                                                                |
| [LLM 虚拟渠道组合与统一模型回退](./llm-virtual-channel-investigation.md)           | 实施中 | D-P1-05，主备组合、对话入口和下游绑定迁移已落地；继续专用操作与组合探测                                                                      |
| [Regex Applier Agent 接口](./regex-applier-agent-integration.md)                   | 待实施 | 完成 4 个 Agent 方法、元数据声明和定向验证，并同步关闭 AIO-I-005                                                                             |
| [决策模型与 Decisions API 覆盖](./decision-model-and-decisions-api-coverage.md)    | 候选   | Jev/System One 已接入；OpenAI Decisions API 渠道与开源决策模型 id 待确认后按需做                                                             |
| [前端平台隔离层与 Electron 迁移准备](./frontend-platform-bridge-isolation-plan.md) | 活动   | 隔离层与 Electron 基础宿主已落地；继续迁移网络、流式通道与 Rust 专项能力                                                                     |
| [Cordis 架构演化总纲](./cordis-modular-architecture-blueprint.md)                  | 待实施 | 战场一（插件系统 Cordis 化）与战场二（独立会话运行时从零生长）双轨并行，详见演进路线与[经验复盘](./cordis-runtime-postmortem-and-lessons.md) |
| [设置表单与配置状态评审](./settings-state-management-review-20261114.md) | 已完成 | LLM / OCR 草稿保存、渠道探测绑定与后台开发监听已落地并完成定向验证；保留评审与实施记录 |

## 5. 活动工具计划入口

| 模块                                    | 状态   | 权威入口或下一动作                                                                                                                                               |
| --------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-manager`、`user-profile-manager` | 待收口 | [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md)，执行 D-P0-03                                                                                  |
| `knowledge-base`、`retrieval`           | 待收口 | [Knowledge 计划索引](../../src/tools/knowledge-base/docs/Plan/README.md)，执行 D-P0-01                                                                           |
| `recall`                                | 待收口 | [Recall 检索管线计划](../../src/tools/recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md)，执行 D-P0-02（正式版前检查，主体已完成，不阻断 Alpha） |
| `llm-chat`                              | 活动   | [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md)，按 D-P0-07、D-P1-03、D-P1-04、D-P2-04 排序                                                    |
| `dir-search`                            | 待收口 | LLM/VCP 普通调用与宽范围资源止损已验收，执行 D-P0-04 的专项安全、资源基准和上游集成                                                                              |
| `translator`                            | 待实施 | 执行 D-P2-01                                                                                                                                                     |
| `token-calculator`                      | 待实施 | 桌面核心 Phase 0–4.5、6 已完成，仅执行 D-P2-03 的 Phase 5 远端下载                                                                                               |
| `rich-text-renderer`、`web-distillery`  | 按需   | 先复核基线或现代码差异                                                                                                                                           |
| `media-generator`                       | 待收口 | [计划索引](../../src/tools/media-generator/docs/Plan/README.md)，执行 D-P2-07                                                                                    |
| `wallpaper-detector`                    | 待收口 | 执行 D-P3-01                                                                                                                                                     |
| `embedding-playground`                  | 待收口 | 主体代码已实施，执行 D-P2-09 的核心交互与结果验收                                                                                                                |
| `transcription`                         | 待收口 | OCR 配置、UI 和引擎分流已实施，执行 D-P3-03                                                                                                                      |
| `weather`                               | 候选   | [天气工具接入调查与方案](../../src/tools/weather/docs/Plan/weather-feature-plan.md)：首期 UAPI、轻量适配、Store 统一状态及可选 Key；多源差异保留为参考           |

## 6. 回写顺序

1. 更新模块施工清单中的状态、验证命令和实现偏差。
2. 更新本文对应 `D-*` 项和台账。
3. 主体完成但仍有平台验证时，改为“待收口”，并删去已完成的逐步施工说明。
4. 全部验收通过后，将稳定契约转入架构或指南，删除无剩余任务的计划与 review 文档。
