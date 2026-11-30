# Token Calculator: 架构与开发者指南

本文档解析 Token Calculator 工具的内部架构、设计理念和数据流。

## 1. 核心概念

Token Calculator 既是一个**面向用户**的 Token 计数器，也是 AIO Hub 内部**面向其他模块**（如 LLM Chat、Web Distillery）的统一 token 计算服务。它围绕「**Tokenizer 资产注册表**」组织所有分词器。

### 1.1. 资产注册表 (Tokenizer Asset Registry)

每个分词器抽象为一个 **Profile**，包含：

- 来源：`bundled`（应用打包）、`local`（用户导入）、`remote`（远端下载）
- 置信度：`exact` / `close` / `estimated`
- 匹配模式：用于把 `modelId` 自动映射到该 Profile 的正则数组
- 校准参数：`multiplier`、`fixedOverhead`、`perMessageOverhead` 等

Profile 由 [`tokenizerRegistryStore`](./stores/tokenizerRegistryStore.ts) 集中管理，分为：

- **内置 Profile**：由 [`builtin-tokenizer-index.ts`](../../shared/tokenizers/builtin-tokenizer-index.ts) 提供三套资产：OpenAI `o200k_base`（`gpt4o`，兼任通用估算）、Gemini 近似词表（`gemini`）和官方 DeepSeek V4.1-Flash-1017（`deepseek`）。前两套来自 npm 包，DeepSeek 的固定版本 JSON 与 MIT 许可保存在 `src/shared/tokenizers/assets/deepseek/`。每次启动从轻量元数据重建；构建期输出 `tokenizers/<profile>/*.json.gz`，仓库资产的许可证随资源分发。
- **用户 Profile**：本地导入或远端下载，持久化在 AppData `tokenizer-registry/profiles.json`。
- **匹配规则**：用户在「匹配规则」Tab 添加的显式覆盖，存于 `tokenizer-registry/rules.json`。

开发模式下，`scripts/vite/tokenizerAssetPlugin.ts` 的虚拟模块只生成资产 URL 清单；首次 HTTP 请求对应资产时才异步读取并 gzip 压缩。同一服务内的并发请求和后续请求共享缓存，生成失败后允许重试。生产构建仍在构建期输出上述 gzip 静态资源。

### 1.2. 主线程权威态 + Worker 无状态镜像

`tokenizerRegistryStore` 是注册表的唯一**权威态**（Single Source of Truth）。Worker 内部只持有一份由主线程通过 `init` 消息推送的**镜像**：

```
主线程 Store (权威)        Web Worker (镜像)
─────────────────         ──────────────────
profiles, rules    ─init→  engine.setRegistry(...)
                  ←ready─
                  →init←─
                  ←initialized─
```

任何注册表变更（安装 / 卸载 / 改规则 / 启用禁用）都通过 `calculatorProxy.restartWorker()` 重建 Worker，避免双向同步的复杂度。

### 1.3. tokenizer.json 按需推送

bundled / local / remote 来源的 Profile 都可能包含可达 MB 级的 `tokenizer.json` 文件。这些**不参与 init 阶段的批量传输**，而是由 Worker 在首次调用时按需请求；bundled 资产由主线程从 gzip 静态资源读取并解压：

```
Worker → 主线程: { type: "needProfileData", profileId }
主线程: bundled=fetch+gunzip；local/remote=读 AppData 文件
主线程 → Worker: { type: "profileData", profileId, tokenizerJSON, ... }
Worker: TokenizerLoader.fromPreTrained({ tokenizerJSON, tokenizerConfig })
```

Worker 内部对已实例化的 tokenizer 做 LRU 缓存。

### 1.4. Worker 离线计算

为避免长文本计算阻塞主线程，所有分词、编码、解码均在 Web Worker 中执行。

- **代理**：[`calculator.proxy.ts`](./worker/calculator.proxy.ts) 封装 `postMessage` 协议，对外暴露 Promise 接口。
- **启动队列**：Worker 启动 / 重启期间的所有请求会被压入 `startupQueue`，待 `initialized` 后 flush，对调用方无感。
- **错误恢复**：Worker 异常 → terminate → 1s 后重启 → 重新走 ready/init 流程。

### 1.5. 计算结果扩展（向后兼容）

`TokenCalculationResult` 在 v1 基础上新增字段，全部为 optional：

- `rawCount`：未经 calibration 的原始 token 数
- `tokenizerProfileId` / `tokenizerConfidence`：命中的 Profile 信息
- `appliedCalibration`：实际应用的校准参数

跨模型借用 OpenAI 词表时，结果使用 `estimated`；Gemini 和 DeepSeek 的家族匹配使用 `close`。这两种结果均标记 `isEstimated: true`。消息与媒体聚合保留文本结果的 profile、置信度与校准信息；`rawCount` 对应原始文本 Token，`count` 对应最终总数。

`count` 字段的语义保持不变（始终是最终值），LLM Chat 等下游模块**零改动**继续工作。

### 1.6. 多模态 Token 计算

图片 / 视频 / 音频的 token 估算由 [`tokenCalculatorEngine`](../../shared/tokenizers/token-calculator-engine.ts) 主线程实例同步执行，不走 Worker（计算量小，无需异步化）：

- **OpenAI 瓦片法**（GPT-4o vision 等）
- **Gemini 2.0 瓦片法**
- **DeepSeek V4.1 视觉输入折算法**
- **固定成本法**（Claude 3）
- **时长 × 单价**（视频 / 音频）

### 1.7. Electron Agent 的 Node 执行端口

`electron/token-calculator.ts` 复用同一个 `TokenCalculatorEngine`，以按上下文固定的注册表和模型快照提供 `createScope()`。它直接读取 Vite 构建的 gzip 内置资产及应用目录中的本地/远端缓存，与 Renderer / Worker 共用解析与回退行为。Renderer 的 Pinia/Web Worker 路径继续服务现有界面与生产聊天。

`core/messageTokenCalculator.ts` 承接文本结果与媒体成本合并，`core/registrySnapshot.ts` 承接内置覆盖；这两处由 Renderer 与 Node 共用。纯尺寸缩放算法位于 `src/utils/imageDimensions.ts`，原 `imageProcessor` 继续重导出。Node 服务覆盖文本、图片尺寸计费及音视频时长计费。`electron/context-images.ts` 的任务 scope 复用原生像素分析及共享切点算法，按真实切片尺寸包装消息计费；实际图片发送复用相同的字节快照与计划。PDF/Office 与转写转换继续接线。

## 2. 架构概览

| 层级        | 模块                                                                     | 职责                                      |
| ----------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| **View**    | [`TokenCalculator.vue`](./TokenCalculator.vue)                           | Workspace 容器（4 个 Tab）                |
| **Tabs**    | [`workspace/*Tab.vue`](./components/workspace/)                          | 计算 / 分词器库 / 匹配规则 / 校准         |
| **State**   | [`useTokenCalculatorState.ts`](./composables/useTokenCalculatorState.ts) | UI 响应式状态（输入、模型选择、计算结果） |
| **Store**   | [`tokenizerRegistryStore.ts`](./stores/tokenizerRegistryStore.ts)        | Profile / Rule 的主线程权威态             |
| **Proxy**   | [`calculator.proxy.ts`](./worker/calculator.proxy.ts)                    | Worker 通信代理 + 启动握手 + 重启         |
| **Worker**  | [`calculator.worker.ts`](./worker/calculator.worker.ts)                  | 后台计算节点                              |
| **Engine**  | [`tokenCalculatorEngine.ts`](../../shared/tokenizers/token-calculator-engine.ts)            | 纯逻辑计算引擎（无 UI 依赖）              |
| **Service** | [`token-calculator.registry.ts`](./token-calculator.registry.ts)         | 跨模块服务外壳                            |

## 3. 数据流：计算一段文本

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as UI (CalculatorTab)
    participant State as useTokenCalculatorState
    participant Store as tokenizerRegistryStore
    participant Proxy as calculator.proxy
    participant Worker as Web Worker
    participant Engine as 引擎实例

    User->>UI: 输入文本 / 选择模型
    UI->>State: handleInputChange
    State->>Proxy: calculateTokens(text, modelId)

    alt Worker 未 ready
        Proxy->>Proxy: 请求入 startupQueue
    end

    Note over Store,Proxy: 初始化期间
    Store-->>Proxy: setSnapshotProvider(getSnap)
    Worker-->>Proxy: ready
    Proxy->>Worker: init(profiles, rules)
    Worker->>Engine: setRegistry
    Worker-->>Proxy: initialized
    Proxy->>Worker: flush startupQueue

    Worker->>Engine: calculateTokens
    Engine->>Engine: resolveProfile (rule → metadata → pattern)

    Engine->>Worker: profileDataFetcher(profileId)
    Worker->>Proxy: needProfileData
    alt profile.source 为 bundled
        Proxy->>Proxy: fetch gzip 静态资源 + 解压
    else profile.source 为 local / remote
        Proxy->>Proxy: 读 AppData 文件
    end
    Proxy->>Worker: profileData(JSON)
    Engine->>Engine: TokenizerLoader.fromPreTrained

    Engine->>Engine: encode + applyCalibration
    Engine-->>Worker: TokenCalculationResult
    Worker-->>Proxy: response(result)
    Proxy-->>State: resolve Promise
    State->>UI: 响应式更新 ResultPanel
```

## 4. 解析优先级

引擎为 `modelId` 寻找 Profile 的顺序：

1. **用户匹配规则**（store.rules，按优先级排序）
2. **已保存模型的 `tokenizerProfileId`**（由模型元数据在创建、导入、刷新或应用预设时固化）
3. **Profile.modelPatterns**（注册表里所有 enabled profile 的正则匹配）
4. **OpenAI 通用估算**（已启用的 `gpt4o`）
5. **字符级估算**（通用词表禁用或加载失败时，使用 [`estimateTokens`](../../shared/tokenizers/token-calculator-engine.ts) 的中英文混合启发式）

命中的资产加载或编码失败时也先尝试 OpenAI，再使用字符估算。存量 `gpt4` / `claude` / `llama3_2` / `qwen3` 标识在共享引擎中兼容为 `gpt4o`，`deepseek_v3` 兼容为 `deepseek`；用户规则与仍可用的用户资产绑定优先。DeepSeek 旧覆盖继续生效；其他已删除资产的校准设置留在其原标识下。

匹配命中后，叠加该 Profile 的 `calibration`：

```
count = round(rawCount * multiplier + fixedOverhead)
```

## 5. 跨模块调用

LLM Chat 等模块通过 [`tokenCalculatorService`](./token-calculator.registry.ts) 调用：

```ts
import { tokenCalculatorService } from "@/tools/token-calculator/token-calculator.registry";

const result = await tokenCalculatorService.calculateMessageTokens(
  text,
  modelId,
  attachments
);
// result.count: 已应用 calibration 的最终值
// result.tokenizerConfidence: "exact" | "close" | "estimated"
```

调用方**只关心 `count`**，新增字段是 optional。

## 6. 匹配规则（Phase 4 已实现）

「匹配规则」Tab（[`TokenizerRuleTab.vue`](./components/workspace/TokenizerRuleTab.vue)）提供：

- **规则列表**：按优先级（数字越大越靠前）展示用户自定义规则；
- **CRUD**：新建 / 编辑 / 删除 / 启用-禁用 / 上移-下移；
- **正则即时校验**：表单内输入正则后立即提示语法错误；
- **命中测试器**：输入任意 modelId，实时显示命中的 Profile + 匹配来源（用户规则 / metadata / pattern / fallback）；
- **快捷创建**：测试未命中时一键以 `^<id>$` 模板创建规则。

所有变更通过 [`useTokenizerRegistryStore.upsertRule`](./stores/tokenizerRegistryStore.ts) / `deleteRule` 触发 `persistAndRestart`，自动重启 Worker 同步注册表。

## 7. 本地导入（Phase 3 已实现）

「分词器库」Tab 顶部的「导入」按钮打开 [`TokenizerImportDialog`](./components/library/TokenizerImportDialog.vue)，覆盖三类入口：

- **本地文件**：单/多个 `tokenizer.json`、`tokenizer_config.json` 等；
- **本地目录**：Hugging Face fast tokenizer 目录（自动扫描已知文件名）；
- **压缩包（ZIP / TAR / TAR.GZ）**：自动选择包含 `tokenizer.json` 的 Hugging Face 目录，读取必要 JSON 到内存后再导入；
- **远端 URL**：直接粘贴 `tokenizer.json` URL（可选附 `tokenizer_config.json`）。

流程：

1. [`tokenizerAssetScanner`](./services/tokenizerAssetScanner.ts) 探测资产形态，输出 `TokenizerImportScanResult`，包含 `format` / `loadability` / `suggestedConfidence` / 警告信息；
   - 压缩包（ZIP / TAR / TAR.GZ）导入只消费归档内选中 tokenizer 目录的已知文件，并限制压缩包与 JSON 大小，避免把路径直接写入用户资产目录；
   - 当前精确支持 `hf-tokenizer-json` / `hf-directory`；
   - `legacy-bpe` / `wordpiece-vocab` / `tiktoken-bpe` / `sentencepiece-model` / `tekken-json` / `gguf-metadata` 等形态只做识别+提示，不伪装成功导入；
   - 缺失 `tokenizer_config.json` 时自动生成最小配置（带 `tokenizerConfigGenerated` 标记），同时把置信度降级为 `close`。
2. 用户在弹窗里填写显示名 / Profile ID（强制 `user.` 前缀）/ 匹配正则 / 置信度等元数据。
3. [`tokenizerAssetService`](./services/tokenizerAssetService.ts) 执行：
   - 用 `@lenml/tokenizers` 跑样本计数测试（ASCII / 中文 / emoji / 特殊 token / 换行）；

- 内置模型资产由构建期 gzip 插件输出，运行时通过 `tokenizerAssetService` 解压后复用 `needProfileData` 通道；
  - 把资产落盘到 `AppData/tokenizer-assets/<profileId>/`，远端 URL 通过 `@tauri-apps/plugin-http` 下载缓存；
  - 写出 `install-manifest.json`（schemaVersion / 来源 / 文件清单 / 警告）。

4. [`tokenizerRegistryStore.installProfile`](./stores/tokenizerRegistryStore.ts) 写盘 `profiles.json` 并触发 `calculatorProxy.restartWorker()`。
5. 主线程通过 [`syncProxyReaders`](./stores/tokenizerRegistryStore.ts) 把 [`readProfileFiles`](./services/tokenizerAssetService.ts) 注入到 [`calculatorProxy.setProfileDataReader`](./worker/calculator.proxy.ts)，Worker 在首次使用该 Profile 时按需取数。

「分词器库」面板对用户 Profile 提供卸载按钮，卸载会同时清理引用该 Profile 的匹配规则（[`uninstallProfile`](./stores/tokenizerRegistryStore.ts)）。

## 8. 未来展望

- **Phase 5**：远端下载（GitHub Release Asset Index）
- **Phase 6**：校准参数可视化
- **Phase 7**：移动端 profile 展示（按需）
- **后续加固**：Profile schema 的 Zod 校验、Hugging Face 慢分词器 / SentencePiece / tiktoken / Tekken / GGUF 等形态的转换器或 adapter
