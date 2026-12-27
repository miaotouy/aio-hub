# FFmpeg 多媒体工作台架构文档

## 1. 概述

FFmpeg 多媒体工作台是 AIO Hub 中的核心音视频处理模块。它通过 Tauri 调用 Rust 后端，实现了对 FFmpeg 进程的高效管理、实时进度监听和多任务并行处理。该工具旨在为用户提供从简单预设转换到高级自定义参数配置的全方位多媒体处理方案。

简单模式可选择 CPU 软件编码、NVIDIA NVENC 或 Intel QSV，并与 H.264 / H.265 格式联动；画质参数沿用 `executionPlan` 的 CRF / CQ / global_quality 映射。硬件解码开关独立控制输入侧加速。

工作台文件卡片展示输出体积预估与输出分辨率。指定码率时按执行计划中的音视频码率和输出时长换算，完整流拷贝按源体积与时长比例估算；CRF / CQ 等内容相关模式由用户点击「采样预估」，复用 `run_ffmpeg_plan` 编码三个均匀分布的短片段（每段 4 秒，12 秒以内直接编码整个输出范围），按实测总字节数 / 总时长外推。预估包含裁剪和音频设置，结果注明误差，并在预计增大时提示。参数、文件变化和组件卸载会撤销采样，暂存文件位于应用数据根目录的 `temp/ffmpeg-estimate/<随机目录>/`，执行结束后清理；采样复用宿主进程管理，独立于任务历史。自定义命令保留实际输出提示。

快捷分辨率保留原有 `scale=<预设宽度>:-2` 存储值，经 `src/shared/ffmpeg/resolution.ts` 解析成横竖屏自适应的等比缩小滤镜。例如 480p 的边界为横屏 854×480、竖屏 480×854，较小来源保持原尺寸，输出宽高在边界内对齐偶数。其他手写滤镜按原值执行。

处理模式与执行参数归 `src/shared/ffmpeg/types.ts`，供共享执行计划与工作台直接引用；预设、进度、任务、页面配置与探测投影保留在工作台 `types.ts`。

## 2. 目录结构

```text
src/tools/ffmpeg-tools/
├── components/                 # UI 组件
│   ├── FFmpegWorkbench.vue     # 工作台主面板（文件导入、参数配置）
│   ├── FFmpegImageSequence.vue # 序列帧工作区（目录识别、帧范围、配音与输出）
│   ├── FFmpegTaskMonitor.vue   # 任务监控（进度跟踪、状态管理）
│   ├── FFmpegSettings.vue      # 全局配置（二进制路径、并发控制）
│   ├── FFmpegParamsForm.vue    # 参数表单（音视频编码器、码率、分辨率等）
│   ├── FFmpegPresetManager.vue # 预设管理（内置预设与用户自定义快照）
│   ├── FFmpegConsole.vue       # 实时日志输出控制台
│   ├── MediaInfoPanel.vue      # 媒体元数据展示
│   └── MediaInfoDialog.vue     # 媒体信息详情弹窗
├── composables/
│   ├── useFFmpegCore.ts        # 核心逻辑封装：调用 Rust 命令、监听全局事件
│   └── useTrimKeyframes.ts     # 关键帧查询服务（按输入文件缓存、过期请求丢弃）
├── utils/
│   ├── executionPlan.ts        # 唯一执行计划：argv、质量/编码器策略与终端格式化
│   ├── imageSequence.ts        # 序列识别、补零模式与连续帧范围校验
│   ├── naming.ts               # 自动命名与输出容器推导（纯逻辑）
│   ├── args.ts                 # 命令文本解析与序列化（引号、转义、PowerShell 引用）
│   ├── paramBlocks.ts          # 自定义参数积木与作用域转换（纯逻辑）
│   ├── trim.ts                 # 时间裁剪解析/校验/关键帧吸附（纯逻辑）
│   ├── lifecycle.ts            # 终态/取消/进度与输出路径预留纯逻辑
│   └── persistence.ts          # 持久化逻辑（配置/任务/预设的存储）
├── ffmpegStore.ts              # Pinia 状态中心：管理任务队列、配置和预设
├── types.ts                    # 工作台预设、进度、任务与探测投影
├── FFmpegTool.vue              # 插件入口组件（Tab 导航容器）
└── ffmpegTools.registry.ts     # 工具注册定义

src-tauri/src/commands/
└── ffmpeg_processor.rs         # Tauri 后端实现

electron/
├── ffmpeg.ts                   # Electron 探测、执行、进度与窗口级任务管理
└── ffmpeg-frames.ts            # Electron 区间抽帧、ROI 和帧事件
```

## 3. 核心架构与数据流

### 3.1 总体架构

系统采用 **前端驱动 + 后端执行** 的异步架构：

1.  **前端 (Vue 3)**: 负责 UI 交互、参数构建、任务状态维护。
2.  **后端 (Rust)**: 负责子进程生命周期管理、stderr 流式解析（进度提取）、系统信号处理。
3.  **通信层 (Tauri IPC)**: 通过 `invoke` 发起异步任务，通过 `Emit` 事件回传进度。

### 3.2 数据流向图

```mermaid
graph TD
    User[用户操作] --> UI[FFmpegWorkbench]
    UI --> Params[参数构建 & 预设匹配]
    Params --> Store[ffmpegStore: addTask]
    Store --> Core[useFFmpegCore: startProcess]

    Core -- invoke: run_ffmpeg_plan --> Rust[Rust Backend]

    subgraph Rust 后端进程管理
        Rust --> Cmd[tokio::process::Command]
        Cmd --> Child[FFmpeg 子进程]
        Child -- stderr --> Parser[Line-by-line Parser]
        Parser -- 匹配进度 --> Event[Tauri Event: ffmpeg-progress]
        Child -- stdout/stderr --> Log[Tauri Event: ffmpeg-log]
    end

    Event -- 监听 --> StoreUpdate[Store: updateTaskProgress]
    Log -- 监听 --> Console[FFmpegConsole: 实时显示]

    StoreUpdate --> Monitor[FFmpegTaskMonitor: UI 更新]
```

## 4. 后端实现细节

### 4.1 Tauri (Rust)

后端逻辑核心位于 `src-tauri/src/commands/ffmpeg_processor.rs`：

- **状态管理**: `FFmpegState` 使用 `Arc<Mutex<HashMap<String, Child>>>` 维护所有活跃的 FFmpeg 进程，并用 `cancelled: Arc<Mutex<HashSet<String>>>` 记录取消意图；`kill_ffmpeg_process` 返回 `{ found }` 且幂等，取消统一返回 `FFMPEG_CANCELLED`。
- **进程启动**:
  - 前端 `utils/executionPlan.ts` 是唯一的命令构造入口，产出 `{ executable, args, ... }`；`run_ffmpeg_plan` 只执行该 argv，不补充、重排或构造业务参数（仅在输出路径前插入应用内部的 `-progress pipe:1 -nostats`）。
  - 使用 `tokio::process::Command` 异步启动。
  - 在 Windows 环境下设置 `CREATE_NO_WINDOW` 标志，防止弹出控制台窗口。
  - 自动处理输出目录创建和输入文件存在性检查。
- **进度解析引擎**:
  - stdout 通过 `-progress pipe:1` 获取结构化 `key=value`（`out_time`/`speed`/`bitrate`/`progress`），行缓冲兼容分块读取，`N/A` 等未知值不覆盖已有值。
  - stderr 仅作为诊断日志转发到 `ffmpeg-log`。
  - 由后端读取源文件时长作为进度分母（不再依赖前端传入 `duration`）；未知时长时前端展示不定进度，成功退出后才标记 100%。
- **元数据提取**:
  - `get_media_metadata`: 快速解析 `ffmpeg -i` 的 stderr 输出获取基础信息，并解析 `audioCodec`/`videoCodec`。
  - `get_full_media_info`: 调用 `ffprobe` 并解析其 JSON 输出，提供详细的流信息。
- **智能码率计算**: 目标体积换算 `-b:v` 由前端 `executionPlan.ts` 在有源时长时完成，后端不再自行计算。

### 4.2 Electron

`electron/ffmpeg.ts` 承接同一组 8 个命令，复用前端执行计划和事件包络。元数据保持部分结果契约：探测不可用时保留文件大小，其余字段为空；ffprobe 优先使用显式路径，其次推导 FFmpeg 同目录。关键帧始终查询整文件，只将 CSV 首列解析为时间戳，兼容附带帧 side data 的输出。

任务按 `(webContents.id, taskId)` 索引，并绑定创建时的文档代次；探测也纳入生命周期。取消支持预启动意图，返回 `{ found }`；同窗口重复运行 ID 拒绝，多个窗口可独立使用相同 ID。导航/刷新、渲染进程退出、关窗会撤销所属任务，应用退出等待全部任务收尾。进度与日志通过 owner 私有发送，旧文档与已取消任务停止投递。转录管理器取消音视频任务时同步调用同 ID 的 `kill_ffmpeg_process`。

使用无 shell 子进程和进程树终止；Windows 隐藏控制台，POSIX 创建进程组。UTF-8 日志和进度支持任意管道分片及 CR/LF，限制单行与错误尾部长度，成功结束才发送 100%。`electron/ffmpeg-frames.ts` 对区间/间隔/ROI 做校验，最多 100000 帧；按序观察 JPEG 大小稳定后发出 `video-ocr-frame`，退出后补齐剩余文件并发出 OCR 阶段进度。

2026-11-05 已通过 Windows 生产资源验证媒体转换、元信息/关键帧、ROI 抽帧、工作台交互、跨窗口取消隔离及刷新/关窗/退出回收。转录已验证真实 MP3→PCM WAV、本地受控 STT multipart 上传和派生结果读写；真实 ASR/视频 OCR 模型及 macOS/Linux 运行另行验收。

## 5. 状态管理 (Pinia)

`useFFmpegStore` 管理以下核心状态：

- **Tasks**: 响应式任务列表。
  - 状态机：`pending` -> `processing` -> (`completed` | `failed` | `cancelled`)。
  - 持久化：任务记录和日志通过 `persistence.ts` 存储在本地，支持应用重启后查看。
- **Config**:
  - 存储 FFmpeg/FFprobe 二进制路径。
  - 管理并发任务数限制。
- **Presets**:
  - 内置预设：针对常见场景（如微信、抖音、极致压缩）优化的参数，并提供不添加缩放滤镜的原始分辨率画质预设。
  - 应用视频或转换预设时，会先清除已选分辨率缩放及其他互斥的视频质量参数，再按预设快照覆盖配置。
  - 用户预设：支持将当前参数快照保存为自定义模板。

切换至自定义模式时，前端会将当前快捷配置生成的参数写入 `customArgs`，自定义编辑器与命令预览共享同一套参数构建逻辑；用户无需手动复制预览中的参数。

自定义参数支持积木编辑：`customGlobalArgs`（`-i` 前、`-y` 前）、`customInputArgs`（`-i` 前）与 `customArgs`（`-i` 后、输出路径前）三作用域，由 `utils/paramBlocks.ts` 在文本与积木间无损转换，保留无值开关、重复参数与显式顺序，未识别 token 作为原始块保留。原始文本编辑入口始终可用。

预览、复制与工作台执行统一使用 `utils/executionPlan.ts` 的 `buildExecutionPlan`：
预览显示真实可执行文件和完整输入输出路径，复制按钮按 PowerShell 语义（`&` 调用运算符、单引号字面量）转义，并明确标注目标 Shell 为 PowerShell。

质量参数按编码器选择：NVENC 使用 `-cq`，QSV 使用 `-global_quality`，VP9/软件编码使用 `-crf`；preset 在 NVENC 下映射为 `p1..p7`。目标体积模式在有源时长时换算 `-b:v`。

工作台音频模式默认启用 `copyCover`，M4A、MP3、FLAC 按输出后缀选取第一条音轨和可选封面，排除普通视频流。关闭封面、其他容器以及未启用该选项的后台提取任务沿用 `-vn`。编码和容器配对见 `src/shared/ffmpeg/audio.ts`，预设保存封面选项。

输出命名与容器由 `utils/naming.ts` 统一处理：自动名称基于输入文件名、`FFmpegParams` 与 `MediaMetadata`（含 `audioCodec`/`videoCodec`）推导，`appendParamsToName` 时后缀使用实际质量标签（如 `cq23`）；`container` 字段可显式指定输出容器，未指定时按处理模式、自定义 `-f` 与源编码推导扩展名。用户手动改名后不再被参数变化覆盖，提交时对同路径、已存在文件与路径占用做校验。

时间裁剪由 `utils/trim.ts` 与 `buildExecutionPlan` 协同：非自定义模式下 `trimStart` 生成 `inputArgs` 的 `-ss`、`trimEnd` 生成输出侧 `-t`；`trimMode === "fast"` 强制 `-c copy` 并跳过画质/滤镜，`"precise"` 复用当前编码质量策略。`plan.totalDuration` 以裁剪后时长作为进度分母。快速模式的关键帧吸附通过后端 `get_media_keyframes`（ffprobe `-skip_frame nokey`，整份文件扫描）与前端按文件缓存实现，仅展示请求与实际起点的差异，不保证所有容器的绝对安全边界。

## 6. 处理模式与参数逻辑

| 模式           | 逻辑实现                                          | 应用场景                       |
| :------------- | :------------------------------------------------ | :----------------------------- |
| **视频重编码** | 指定 `-c:v` (如 libx264/libx265) 和 `-crf` 或码率 | 视频压缩、画质优化             |
| **流拷贝**     | 使用 `-c copy`                                    | 极速转换封装格式（不改变编码） |
| **音频提取**   | 按输出格式映射音轨与内嵌封面                                   | 视频转 MP3/AAC/FLAC            |
| **自定义模式** | 允许用户直接输入原始命令行参数                    | 高级用户自定义需求             |

## 7. 关键特性

- 支持 `hwaccel auto` 开启硬件加速解码/编码（如 `nvenc`）。
- 毫秒级的进度更新和流式日志输出。
- 进程异常退出捕捉。
- 应用重启时自动清理旧任务状态（将 `processing` 标记为 `cancelled`）。
- 适配 AIO Hub 的毛玻璃外观系统；当前工作台为单文件模式，拖入多个文件时仅取第一个。

## 8. 序列帧合成

入口为独立的「序列帧合成」页签，工作区始终展示来源、帧范围、编码、配音、输出与预览。选择目录或任意一帧后，通过 Tauri 文件系统读取当前目录中的文件，按文件名最后一段数字识别序列；前后缀、扩展名和补零规则不同的序列分别列出。支持 PNG、JPEG、TIFF、BMP、WebP、EXR；实际解码能力取决于当前 FFmpeg。EXR 等线性 / HDR 输入需要由用户在渲染软件中完成适合输出的色彩转换。

- 来源区域支持拖入渲染目录或任意一帧，也可使用选择按钮；刷新会重读目录并保留所选序列、自定义帧范围和输出位置，默认全范围随新增帧更新。目录中序列全部移除时清空旧序列。
- 选择序列后默认使用整个帧范围，允许调整起止帧与小数帧率。生成的输出路径与图像输入模板沿用目录的分隔符风格，兼容 Windows 盘符、UNC 和 Unix 路径。
- `utils/imageSequence.ts` 共用连续范围校验。预览与提交均检查缺帧，提交前重读目录，提示缺失编号供用户补齐或缩小范围。
- 配音区域支持拖入音频或带音轨的视频，也可使用选择按钮；两种入口共用音轨校验，提交时再次读取媒体元数据确认音轨；执行显式映射序列画面 `0:v:0` 和外部文件第一条音轨 `1:a:0`，音频编码为 AAC。音轨从输出起点播放，超出画面时长的部分截断，短音轨通过 `apad` 补静音。
- `buildExecutionPlan(params, { imageSequence })` 生成 image2 输入参数（帧率、起始编号、编号模板）和多输入 argv，复用 `buildOutputArgs` 的画质与编码器规则。实际输出保留源尺寸，奇数宽高向上补齐到偶数；输出为 yuv420p 的 MP4 / MOV / MKV。
- `inputPath` 指向所选范围真实起始图像，argv 的图像输入使用转义后的编号模板。输出以选定帧数和时长共同限定，进度分母为帧数 / 帧率。
- 预览、PowerShell 复制与执行共享计划；任务复用 Store 的输出路径预留、日志、取消和终态处理，统一出现在任务监控中。输出覆盖须确认，并检查输入同路径和其他任务占用。

## 平台命令与路径

工作台和序列帧共用 `useFFmpegCommand`：Windows 预览/复制 PowerShell 命令，Linux/macOS 预览/复制 POSIX Shell 命令。参数按对应 Shell 的单引号规则转义；原生执行始终使用执行计划中的原始 argv。输出预留和输入覆盖比较按绝对路径形态区分：盘符/UNC 沿用 Windows 大小写规则，POSIX 保留大小写、字面反斜杠及文件名尾部空格。
