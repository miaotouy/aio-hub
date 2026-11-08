# 插件异步任务支持架构

当前桌面端由共享 Bun 后台持有插件执行、工具任务与 Sidecar 进程，Tauri 和 Electron 窗口负责提交、观察和人工取消。施工进度见[整体实施计划](../Plan/chat-agent-tool-runtime-backend-rebuild.md#当前接线断点)。本文覆盖已接通的请求型 Sidecar 与 API v3 OCR 作业。Native 动态库已由同一后台租约管理独立进程；JavaScript 插件加载、生命周期、动态方法与进度也已接同一后台任务；聊天上下文及动态设置贡献继续按计划交接。

## 所有者与调用链

| 组件                                      | 职责                                                   |
| ----------------------------------------- | ------------------------------------------------------ |
| `src/backend/tools/runtime.ts`            | 保存操作回执与任务结果，提供任务快照、进度及取消排空   |
| `src/backend/plugins/runtime.ts`          | 按插件保存态注册服务，持有资源租约、常驻代际与进程恢复 |
| `src/backend/plugins/jobs.ts`             | 每插件串行作业，关联 ACK、主动事件、取消及物理收尾     |
| `src/backend/plugins/ocr.ts`              | 解析确切 OCR 贡献、检查模型、执行批次并映射图片结果    |
| `src/shared/runtime/plugin-ocr-client.ts` | 提交和观察私有 OCR 任务，确认取消排空后释放输入        |

上表路径相对仓库根目录。进程通信复用 `src/background-runtime/host/sidecars.ts`。窗口的 `usePluginOcrEngine()` 与后台图片／PDF 转写使用同一识别客户端及后台服务。

```text
窗口 OCR / 后台图片、PDF 转写
    → 私有 aio-plugin-ocr.recognize 持久任务
    → 精确解析 pluginId + contributionId，检查启用策略与模型
    → 后台工具租约 → Sidecar 请求或作业
    → 规范化部分结果快照 → 终态结果保存
```

刷新窗口或移除观察者后，已受理任务继续执行。取消通过显式命令提交；同步识别调用返回之前需要确认后台实际收尾，以保留输入文件和栅格作用域的有效期。

## API v3 作业协议

OCR 贡献通过 `capabilities` 声明以下内容：

```json
{
  "executionMode": "job",
  "batchMode": "plugin",
  "streamingResults": true,
  "progressEvent": "ocrProgress",
  "completionEvent": "ocrCompleted",
  "failureEvent": "ocrFailed",
  "cancelledEvent": "ocrCancelled",
  "cancelMethod": "cancelOcrJob",
  "idleTimeoutMs": 300000
}
```

插件需要 API v3、常驻 Sidecar、四个独立事件名称及已声明的取消方法。同一方法的多个 OCR 贡献需采用一致协议。后台生成可信 `jobId`，在发送提交命令前安装与当前进程代际绑定的监听器。

1. 提交命令以普通 RPC `result` 返回 `{ accepted: true, jobId }`。该回执只确认受理。
2. 主动事件采用 `{ type: "event", event, data: { jobId, results } }`。后台消费同代际、同作业事件，聚合属于本次输入的图片结果。有效进度重置无进度超时。
3. 完成／失败／取消事件结束实际作业。终态可能先于提交回执到达，后台仍要验证回执。
4. 宿主方法调用返回最终 `{ results }` 或带部分结果的工具错误；插件线上的 ACK 协议保持原样。

请求型 OCR 使用 `streamId` 关联主动进度及当前代际。宿主分批默认 8 张、最多 32 张；声明插件分批的请求及所有 job 调用整批发送，插件的 `maxBatchSize` 仅描述其自身能力。

## 取消与故障收尾

- 提交回执尚未确认时收到取消，先确认提交，再发送取消方法，避免取消先于作业建立。
- 收到取消请求后停止无进度计时，等待插件取消终态；取消 RPC 的成功回执也仅确认受理。
- 取消宽限期默认 30 秒。取消失败、无终态、提交回执异常或进程退出时，后台确认旧进程及受管进程树回收后释放作业队列。
- 取消 RPC 本身也要收尾，避免迟到超时影响后续作业。下一作业在前一作业实际排空后启动。
- 回收失败保留独立的恢复错误并提示重启应用，该进程代际拒绝后续作业；实际恢复到新代际后再接收调用。调用方将清理失败作为独立故障处理。
- `tools.cancelAndDrain` 返回排空后的任务快照。取消先标记任务状态，收尾期间仍可保存已识别的部分结果；迟到的普通成功返回沿用取消状态。

识别客户端对无法确认的传输回执使用同一操作身份重试，任务受理保持幂等。观察回调抛错时同样先取消排空，随后向调用方返回错误。后台转写作用域取消／销毁也等待已受理的插件识别收尾。

## 进度与持久化

- 结构化 OCR 部分结果只放在目标任务的最新进度快照，单份上限 4 MiB。任务事件环保留状态、消息与数值，跨窗口广播只通知变更。
- 窗口按任务身份读取结果。Sidecar 原始 stdout、stderr 和主动事件正文由后台消费，常规日志继续省略输入和识别正文。
- 成功、失败、取消均保留已完成图片结果，未完成项使用相应终态。图片身份采用二元组关联，避免分隔符碰撞及其他作业图片混入。
- 应用退出停止实际执行；重启沿用工具运行时的中断结算。插件作业自动续跑与终态归档按整体任务恢复范围推进。

## 相关入口

- [Sidecar 线协议与进程生命周期](../guide/plugins/sidecar-plugin.md)
- [后台模块说明](../../src/backend/README.md)
- 行为回归：`src/backend/plugins/ocr.test.ts`、`jobs.test.ts`、窗口 OCR 客户端测试及真实图片转写管线集成。
