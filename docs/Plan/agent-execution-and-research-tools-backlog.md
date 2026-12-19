# Agent 工作执行工具链缺口与规划待办清单

> 状态：2026-12-19 已核对通用 Shell，Step 2 部分完成。搜索与深度研究保留原规划，现状待单独复核。
>
> 涉及模块：桌面后台 `src/backend/`、进程宿主 `src/background-runtime/host/` 和 `src/tools/`。原案中的 Rust 路线保留供对照。
>
> 核心目标：补全 Agent 在操作系统交互（Shell/Terminal）、互联网信息检索（Web Search）与全网深度调研（Deep Research）三个维度的能力缺口。

---

## 1. 现状审视与缺口总览

| 能力维度                         | 当前现状                                                                  | 核心痛点与缺口                                                                                          | 建议规划形态                                          | 优先级 |
| :------------------------------- | :------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------ | :---------------------------------------------------- | :----- |
| **通用 Shell / 终端执行**        | [进程与脚本](../../src/backend/tools/process.ts)已支持一次性执行和会话 Shell | 现有调用等待命令结束，缺少按作业 ID 独立管理后台进程的接口 | 复用 `process`，按需评估后台作业管理 | **P0** |
| **公网搜索引擎 (Web Search)**    | 仅有本地知识库/会话搜索及模型原生黑盒 Grounding（Gemini 专属）            | Agent 无法主动以 Tool 形式查询互联网 SERP（标题/链接/摘要），信息检索链路中断                           | 新增 `web-search` 工具模块（多搜索引擎/聚合器适配）   | **P0** |
| **深度研究循环 (Deep Research)** | 本地知识库已有完整自治研究状态机（`research.ts`），但数据源局限在本地 RAG | 缺少将“公网搜索 + 网页爬取蒸馏”融入深度研究循环的桥梁                                                   | 升级 `research.ts` / 抽象通用 `agent-researcher` 引擎 | **P1** |

---

## 2. 待办事项与详细架构设计规划

### 2.1. 通用 Shell 执行与管理（`process`）

#### 2.1.1. 已有实现

- **入口**：[桌面后台](../../src/backend/services.ts)注册[进程与脚本工具](../../src/backend/tools/process.ts)。`run` 按参数数组启动程序，`shell` 启动一次性 Shell，`run_js` 用内置 Bun 执行 JS/TS，`shell_session` 复用 PowerShell 环境。后两项需为角色[显式开启](../../src/shared/runtime/process-settings.ts)。`test_environment` 和 `close_shell_session` 仅供应用调用。
- **权限**：命令以宿主当前账户权限运行。[进程规则](../../src/shared/runtime/process-permissions.ts)支持逐次确认、按规则审批和完全访问。规则匹配程序、参数或脚本及工作目录；规则模式未命中时请求审批，完全访问仍尊重拒绝规则。启动前校验程序和目录，[工作区检查](../../src/background-runtime/host/file-security.ts)限制跨会话选用工作目录，进程仍可访问账户有权访问的其他路径。
- **执行与输出**：[一次性进程](../../src/background-runtime/host/process-runner.ts)和[会话命令](../../src/background-runtime/host/powershell-session.ts)按次计时，`timeoutMs` 默认 60 秒，范围 100 毫秒至 1 小时，排队和审批另计。`stdout` 与 `stderr` 共用 `maxOutputBytes`，默认 256 KiB，可设 1 KiB 至 1 MiB。超限后继续排空，回执标记 `truncated`，并返回退出码和耗时。超时或取消时终止进程树或结束当前 Shell 会话。
- **生命周期**：[会话 Shell](../../src/backend/tools/conversation-shells.ts)按角色和聊天会话隔离，串行执行，空闲 15 分钟后关闭。`shell_session` 的 `run`、`reset`、`status`、`close` 管理的是解释器环境。每次执行仍等待命令结束，`status` 查询环境状态与目录。

#### 2.1.2. 原设想与剩余缺口

外部 Agent 可以通过一次短命令接收派工，再由自己的运行时持续执行。命令结束、下游开工、轮次完成分别确认。会话关联、用户插话与结果投递见[外部 Agent 调度与独立工作台](./external-agent-workbench.md)，无需等待通用后台作业接口。

原案拟新增 Rust `system-shell`。通用执行已由 `process` 承担。按 `job_id` 启动、列举、轮询和终止独立后台作业仍属待评估能力。原案中的工作目录强隔离、危险命令黑名单、超限输出另存和 GBK 自动探测也未在上述执行路径实现。

---

### 2.2. 公网网页搜索模块 (`web-search`)

#### 2.2.1. 目标
让 Agent 具备主动获取互联网实时信息的能力，返回干净、紧凑的结构化搜索条目（标题、URL、摘要正文）。

#### 2.2.2. 核心架构规划
1. **多 Provider 抽象适配层 (`src/tools/web-search/providers/`)**：
   * **免费/开箱即用通道**：
     * `DuckDuckGo (HTML / Lite)`（无 API Key 依赖，轻量级抓取）。
     * `SearXNG`（支持用户配置自建或公共 SearXNG 实例）。
   * **商业/高质量 Agent 专用通道**：
     * `Tavily Search API`（面向 AI Agent 优化的低噪搜索）。
     * `Bing Web Search API` / `Google Custom Search API`。
     * `Brave Search API`。
2. **结果归一化与清洗**：
   * 输出格式统一为：
     ```typescript
     interface SearchResultItem {
       title: string;
       url: string;
       snippet: string;
       publishedDate?: string;
       score?: number;
     }
     ```
   * 字符预算控制：搜索结果单次返回条数限制（默认 5~10 条），摘要智能截断，防长文本注入。
3. **Agent 接口定义 (`web-search.registry.ts`)**：
   * 暴露方法（`agentCallable: true`）：
     * `search(query: string, count?: number, provider?: string): Promise<string>`

---

### 2.3. 全网深度调研整合 (`deep-research`)

#### 2.3.1. 目标
复用 `knowledge-base/services/research.ts` 的多轮研究状态机（规划 -> 检索 -> 研读 -> 合成），打通公网链路。

#### 2.3.2. 核心链路闭环
```
[Agent 收到调研课题]
         │
         ▼
[Phase 1: Planning] 生成初始搜索词与方向
         │
         ▼
[Phase 2: Search] 调用 `web-search.search` 获得候选 URL 列表
         │
         ▼
[Phase 3: Read & Distill] 调用 `web-distillery.fetchPage`（`engine: "fast"`） 提取核心 Markdown
         │
         ▼
[Phase 4: Synthesis & Gap Analysis]
   - 提取实体、对比事实、记录引用来源 (Citations)
   - 识别知识盲区 (Gaps) 或冲突 (Conflicts)
   - 若未超预算且存在疑点，生成新 Query 回到 Phase 2
         │
         ▼
[Phase 5: Final Report] 输出带有权威引用的结构化报告
```

---

## 3. 任务排期与落地步骤建议

- [ ] **Step 1（先行基建）**：创建 `src/tools/web-search` 工具，优先落地 DuckDuckGo / SearXNG 零门槛适配器与 Tavily API 适配，注册入 `tool-calling`。
- [ ] **Step 2（执行基建，部分完成）**：`process` 已提供命令执行、权限审批、超时与输出截断。剩余工作是确认独立后台作业的使用场景，再决定是否扩展启动、列举、状态查询和终止接口，见 2.1。
- [ ] **Step 3（深度集成）**：解耦 `knowledge-base` 中的 `research.ts`，支持外接 Web Searcher 数据源，形成通用的 Deep Research 解决方案。
