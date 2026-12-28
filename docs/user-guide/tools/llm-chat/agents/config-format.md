# 智能体配置格式

创建智能体时，可以把 YAML 或 JSON 配置导入智能体大厅。聊天侧栏「添加智能体」也提供配置导入入口。应用会在导入时选择或匹配模型绑定；跨设备共享的模板建议通过界面完成渠道与模型选择。

## 一份基础配置

```yaml
type: AIO_Agent_Package
packageFormatVersion: 1
requiredFeatures:
  - ordered-message-content-v1
agents:
  - name: 阅读助手
    agentSchemaVersion: 5
    agentVersion: "1.0"
    displayName: 阅读助手
    description: 帮助整理阅读笔记与问题
    icon: 📖
    modelId: ""
    parameters:
      maxTokens: 4096
    toolCallConfig:
      enabled: false
    presetMessages:
      - id: reading-system
        parentId: null
        childrenIds: []
        role: system
        status: complete
        isEnabled: true
        content:
          - id: instruction
            type: text
            text: 帮助用户理解资料、整理阅读笔记。引用资料时说明出处，信息不足时明确需要补充的内容。
      - id: reading-persona
        parentId: null
        childrenIds: []
        role: user
        type: user_profile
        status: complete
        isEnabled: true
        content:
          - id: persona
            type: text
            text: "{{persona}}"
      - id: reading-history
        parentId: null
        childrenIds: []
        role: system
        type: chat_history
        status: complete
        content: []
    greetings:
      - id: reading-welcome
        name: 开始阅读
        role: assistant
        content: 你正在阅读什么？可以发来资料或告诉我你想解决的问题。
    defaultGreetingId: reading-welcome
    displayPresetCount: 0
```

外层 `packageFormatVersion` 标记整个包的格式。`agents` 里的每个角色都有自己的 `agentSchemaVersion`，用于读取和迁移配置。手写配置时沿用示例里的这两个数字。发布角色更新时，只改作者版本 `agentVersion`，例如 `"1.1"`，也可以省略它。

旧版导出包可直接导入。分享给旧版桌面客户端时，在导出窗口勾选「兼容旧版桌面端」，正文和思考会分别合并为一段。

`modelId` 留空时在导入确认界面选择可用模型。

`name` 用于智能体身份和相关宏，`displayName` 用于界面显示。`parameters` 存放模型参数，具体可用选项随所选模型变化。模型输出预算应结合模型能力和任务调整。

## 预设、开局和来源

`presetMessages` 按数组和注入策略组装。一般系统指令和示例直接按期望顺序排列；`parentId` / `childrenIds` 是旧格式兼容字段，配置作者通过数组与注入策略控制顺序。

消息正文 `content` 使用有序内容块，普通文本为 `{ id, type: text, text }`。块 ID 在一条消息内保持唯一。旧配置中的字符串正文在导入时转换为内容块。

`user_profile` 用于用户档案，`chat_history` 标出聊天历史的位置。省略历史锚点时，运行时将历史接在预设之后；显式锚点便于安排历史前后的消息。

`greetings` 是进入会话时出现的独立开局，`defaultGreetingId` 指定默认开局。给模型学习的示例对话放在预设列表中。`displayPresetCount` 保留旧预设消息的展示能力，新配置通常使用独立开局。

复杂预设可以用 `character_description`、`tool_instructions`、`worldbook` 来源锚点控制角色描述、工具说明和世界书的位置。`presetSources` 记录预设显式管理的来源；编辑这类配置时一起检查来源声明与对应锚点。`injectionStrategy` 和 `toolCondition` 的选项见随包手册中的当前类型参考，操作入口见 [Agent 编辑器指南](./editor-guide.md)。

## 工具与技能

在智能体编辑器中打开「工具调用」，启用实际需要的工具及方法。配置里的总开关为 `toolCallConfig.enabled`，需要关闭工具时设为 `false`。`toolCallConfig.formatMode` 可设为 `auto`、`text` 或 `native`：自动模式根据渠道和模型能力选择投递方式；文本模式通过工具说明参与上下文，原生模式使用模型支持的结构化工具调用。实际消费工具的运行时也与渠道配置有关。

需要技能时，在「技能」页绑定已安装技能。配置字段为 `toolCallConfig.skillAccess.bindings`，以技能名称记录 `enabled` 与读取说明的 `autoApprove` 设置。技能读取使用 `skill:system`，脚本执行另有方法开关与审批。工具总开关、工具和方法开关共同影响可用性。

`toolCallConfig.enabled` 控制 AIO 工具调用。文本投递默认补齐工具说明，预设可通过工具说明锚点、工具宏或手写 VCP 定义和示例自行安排。技能目录按绑定与读取权限生成，思绪按已启用集合的触发条件召回。保存角色时会移除工具和思绪的旧字段 `autoInjectIfMacroMissing` 及 `toolCallConfig.skillAccess.autoInject`。使用文件工具读取资料时，还需要在文件交互工具中允许访问相应目录。具体入口和审批规则见 [工具调用](../tool-calling/index.md)。

## 调整已有配置

编辑前先导出当前配置作为修改依据。保留已有的角色设定、消息 ID、示例、技能绑定、模型选择和资源引用，再修改任务需要的字段。导入后在编辑器中确认模型和相关授权，保存后新建会话检查开局与回复。

上下文压缩、知识库与工具能力按任务配置：长任务可以在上下文设置中启用压缩，知识资料库通过授权绑定供工具检索。具体字段和默认值以本版本的类型参考及界面为准。
