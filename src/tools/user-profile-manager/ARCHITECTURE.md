# 用户档案中心：架构与数据边界

> 大厅与聊天窗口提交档案编辑；[后台仓储](../../backend/user-profiles/repository.ts) 保存档案和全局选择。[聊天运行时](../../backend/chat/pipeline-runtime.ts) 在组装请求时使用已保存的有效档案。

## 1. 所有权与入口

用户档案定义聊天中的用户身份、描述、样式、正则、世界书与快捷操作关联。

- `src/shared/user-profiles/types.ts` 定义 `UserProfile`、编辑数据和默认值；本工具的 `types/profile.ts` 保留导出入口。
- `src/backend/user-profiles/repository.ts` 持有档案、全局选择、版本、删除标记及持久操作回执。
- `src/shared/runtime/user-profiles.ts` 定义两种桌面宿主共用的 RPC、客户端与变更事件。
- `src/backend/services.ts` 按进程装配仓储；后台读取生效身份通过 `userProfiles.resolve()`，无需加载页面。
- 页面通过 `backend-user-profiles-client.ts` 和 storage 适配器提交命令，Pinia Store 保存已接受投影；编辑表单保存各自的草稿及版本。
- [展示入口](./user-profile-manager.presentation.ts)加载用户档案中心，路由为 `/user-profile-manager`。

全局选择指向缺失或已删除的档案时，列表返回空选择并提示重新选择；显式绑定的有效档案仍可使用。读取保留仓储原值，不回退到其他身份。档案内容或标识格式无效仍按仓储错误处理。

## 2. 数据与文件

应用根目录由宿主选定，前端路径展示通过 `getAppConfigDir()` 解析。

```text
user-profile-manager/
├─ repository.json                 原子接受的档案、选择、版本与回执
├─ repository.lock/                写入期间的跨进程锁
├─ repository-backups/{id}/        旧格式迁移源备份
├─ user-profiles-index.json        保留的旧索引
└─ user-profiles/{id}/
   ├─ profile.json                 外部编辑投影
   └─ avatar-*.png 等              头像资源
```

档案的 `repositoryRevision` 由后台附加到读取结果，表单随草稿携带；导出的 `profile.json` 保存业务配置。`settingsRevision` 单独保护全局选择。

仓储在同一原子文件中接受档案删除和全局选择清除。删除保留详情投影与资源，删除标记阻止历史文件在重启后重新出现。恢复通过保留数据或全配置备份处理。

每次操作读取当前仓储文件，支持运行期全配置归档恢复。损坏的权威文件会阻止后续读写，并保留原文件供检查。

## 3. 命令与接受语义

| 方法                        | 行为                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `userProfiles.list` / `get` | 读取完整档案、选择、版本与可行动问题；列表会修复待完成的投影写入          |
| `userProfiles.resolve`      | 显式 Agent 绑定优先，绑定失效时回退已保存的全局档案                       |
| `userProfiles.save`         | 按档案预期版本接受完整配置；新建使用 `expectedRevision: null`             |
| `userProfiles.delete`       | 按版本删除，同时清除指向它的全局选择                                      |
| `userProfiles.selectGlobal` | 按选择版本接受切换，目标档案须存在                                        |
| `userProfiles.markUsed`     | 后台记录使用时间，保持编辑版本稳定；后续配置保存保留较新的使用时间        |
| `userProfiles.refreshFile`  | 显式接纳外部 `profile.json`，按预期版本校验；未知档案可用空版本导入       |

写命令携带 `operationId`。同一操作的重试先查持久回执，再检查当前实体状态；同一标识承载不同请求会被拒绝。刷新回执重放遇到后续版本时只返回旧回执，投影留空，调用方重新读取。

已接受仓储是写入边界，外部投影同步失败会记入问题并在列表读取时重试。投影恢复仅补写缺失文件或仍处于已接受前态的文件。新写入同时记录替换前的文件标识与修改时间，手动还原上一版原文时也能识别为外部编辑。档案和 Agent 共用[文件比对逻辑](../../backend/storage/json-projection.ts)：文件指纹变化时，再与仓储中的完整 JSON 内容比对。旧档案导入时可能补齐默认值。原文件与完整档案有差异时，后台用已验证的迁移备份或显式刷新时记录的原文内容摘要核对。后台重建的文件、仅改变排版或对象键顺序的等价文件可以继续保存。字段值、数组顺序等内容发生变化时，保留外部文件和草稿，等待用户刷新配置。

storage 适配器按具体草稿串行保存。确认丢失后先结算原命令，再发送后续编辑；另一个窗口的读取保持旧草稿的基线。领域拒绝保留编辑内容并向调用方抛错。

## 4. 变更广播与界面

接受写入后，Bun 发出 `user-profiles-changed`，Tauri 与 Electron 转为 `user-profiles://changed`。各窗口 Store 重新读取后台快照；监听安装后补读一次，读取期间收到通知会再读，覆盖订阅和加载竞态。

分离的聊天组件直接连接后台读取和编辑档案。旧窗口状态总线已移除档案列表、全局选择和转发更新操作。

- 主编辑页为每个打开的档案保留同一份草稿，输入、切换启用状态、自动保存和手动保存共用该草稿的写入队列。后台明确拒绝的请求直接移出队列，只有结果未知的请求会在下一次保存前重试。
- 编辑弹窗在打开或切换身份时取快照，后台通知保留当前输入及版本；弹窗统一处理聊天、智能体及预设编辑器内的档案保存，收到保存回执后关闭。
- 保存、删除与全局切换等待接受后更新投影，失败提示保留草稿与重载操作。
- 编辑器用打开时的快照、草稿和最新保存内容做字段合并。跨窗口独立修改自动合并；同一字段有分歧时展示两列差异。`userProfiles.previewFile` 只预览外部修改，确认后 `refreshFile` 同时核对已保存版本与预览文件指纹，文件再次变化时重新展示差异。
- 「刷新配置」会确认替换当前编辑内容，再接纳外部文件；「打开目录」定位详情投影。
- Store 生命周期负责解除事件监听，后台退出等待已接受的仓储操作收尾。

## 5. 旧数据迁移

首次读取且权威仓储尚未建立时，扫描当前模块和 `llm-chat` 中的旧索引、档案目录及 `{id}.json` 格式。当前详情优先，旧来源补齐缺失档案与资产；有效的当前全局选择优先，其次采用旧选择。

- 补齐历史可选字段，保留原标识、正文与关联配置。
- 备份原索引和采用的详情文本；旧文件保持原样。
- 应用内头像复制到档案目录，已有目标资源优先；自动迁移仅访问自有应用资源，外部路径继续保留引用。
- 不可读的索引或权威仓储给出明确错误。单个详情读取失败保留身份和问题记录，阻止草稿将它当作新实体覆盖；修复文件后可按该记录版本显式刷新。
- 应用相对路径统一检查越界、Windows 保留名称和重定向链接。

## 6. 头像、用户资产与消费方

`utils/profileAssetUtils.ts` 解析相对头像名称和历史 `appdata://llm-chat/user-profiles/` 引用。运行期二进制读取复用 `avatarImageCache.ts` 与平台文件接口；上传继续使用共享 `AvatarSelector` 的宿主能力。后台接管档案选择和配置接受，头像选择器完整业务仍沿原资产调用链运行。

「我的资产」通过 [imageLibrary.ts](../../services/imageLibrary.ts) 调用后台 [ImageLibraries](../../backend/agents/image-libraries.ts)。用户与公共图库沿用 `llm-chat/materials/profile-{编码后的档案 ID}/` 和 `public/`。后台将库短码、分组身份、条目及回收批次保存到同级 `libraries.json`。扫描时复用旧文件，跳过回收批次保留的原件。

图片编辑即时提交。头像、历史裁剪来源 `avatarSources` 和默认立绘 `portraitEntryId` 随档案草稿保存。旧档案按原文件名 `portraitAsset` 查找，换图后保留这个关联。聊天选图使用当前生效档案，场景通过 `resolveProfilePortrait(profile)` 取得原图。

删除档案默认保留图库。勾选清图后，档案删除成功再将确认过的条目记入「最近删除」，可从「全部库」另存到其他图库。

现有前端消费方通过本模块 Store 读取；`llm-chat/stores/userProfileStore.ts` 保留 re-export。

| 消费方               | 使用数据                                        |
| -------------------- | ----------------------------------------------- |
| 聊天宏与提示词       | `name`、`displayName`、`content`、`icon`        |
| 聊天正则             | `regexConfig`                                   |
| 上下文世界书         | `worldbookIds`                                  |
| 快捷操作             | `quickActionSetIds`                             |
| 用户消息样式         | `richTextStyleBehavior`、`richTextStyleOptions` |
| Agent 编辑与子 Agent | `userProfileId` 绑定和生效身份                  |
| 标题栏               | 已保存的全局选择与切换操作                      |

后台 `resolve()` 与前端现有解析保持同一优先级。禁用档案从普通选择列表隐藏，显式绑定与全局解析沿用现有行为。历史消息的身份 metadata 保持原有快照。

## 7. 验证入口

- `bun run test:backend-runtime`：迁移、原文件保留、版本冲突、回执重试、使用时间、外部文件保护、退出收尾，以及真实打包 Bun Worker 的协议与重启恢复。
- `bun run test:run -- src/tools/user-profile-manager`：草稿排队、超时重试、旧草稿版本保留、已接受投影、加载竞态、编辑弹窗与头像解析。
- 真实 Tauri / Electron 通过 Dev Control 检查跨窗口通知、冲突、关闭写入窗口、页面刷新及原配置刷新流程。
