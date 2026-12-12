---
name: aio-guide
description: "查阅 AIO Hub 的功能入口、操作手册与配置参考，用于指导应用使用、设置渠道和模型、创建智能体、配置技能与知识库、排查使用问题。"
metadata:
  version: "{{version}}"
  author: AIO Hub
---

# AIO Hub 使用手册

这份资料随应用构建生成。界面操作与当前用户文档共用来源，配置参考从当前源码提取。根据用户的问题查相关章节。

## 查阅入口

- 查功能、页面或设置入口：[功能目录](references/ui/index.md)，[设置目录](references/ui/settings.md)。
- 使用聊天界面：[LLM 对话操作导航](references/ui/manual/llm-chat/index.md)。查[输入框工具栏](references/ui/manual/llm-chat/topics/input-toolbar.md)、[思考强度与 Token](references/ui/manual/llm-chat/topics/input-status.md)或[上下文分析器](references/ui/manual/llm-chat/topics/context-analyzer.md)。
- 查找旧对话或处理分支：[会话管理](references/ui/manual/llm-chat/topics/sessions.md)、[对话树图](references/ui/manual/llm-chat/topics/session-tree.md)、[消息编辑与重试](references/ui/manual/llm-chat/topics/message-actions.md)。
- 发送附件或留存对话：[附件与转写](references/ui/manual/llm-chat/topics/attachments.md)、[导出与分享](references/ui/manual/llm-chat/topics/sharing.md)。
- 处理执行中的对话：[工具调用与审批](references/ui/manual/llm-chat/topics/tool-calling.md)、[分支队列](references/ui/manual/llm-chat/topics/branch-queue.md)、[后台任务与子智能体](references/ui/manual/llm-chat/topics/background-tasks.md)。文件或模型请求出错时查[文件交互工具](references/ui/manual/aio-file-operator/index.md)和 [AI 调用日志](references/ui/manual/llm-call-log/index.md)。
- 在聊天里编辑智能体：从[对话顶栏](references/ui/manual/llm-chat/topics/chat-workspace.md#workspace.edit-current-agent)、[左侧智能体列表](references/ui/manual/llm-chat/topics/chat-workspace.md#workspace.edit-sidebar-agent)或右侧的 [Agent 参数](references/ui/manual/llm-chat/topics/agent-parameters.md)进入。设置项见[智能体编辑器](references/ui/manual/agent-manager/index.md#editor)。
- 调整聊天行为：[全局聊天设置](references/ui/manual/llm-chat/topics/chat-settings.md)、[上下文预算与压缩](references/ui/manual/llm-chat/topics/context-management.md)、[斜杠命令、档案与画布](references/ui/manual/llm-chat/topics/chat-tools.md)。
- 给聊天补充资料或操作：[世界书](references/ui/manual/llm-chat/topics/worldbook.md)、[宏与会话变量](references/ui/manual/llm-chat/topics/macro-variables.md)、[快捷操作](references/ui/manual/llm-chat/topics/quick-actions.md)、[知识资料库与思绪](references/ui/manual/llm-chat/topics/chat-knowledge.md)。
- 接入模型、调整渠道或虚拟渠道：[渠道与模型](references/ui/manual/channel-manager/index.md)。
- 创建、导入或编辑智能体：[智能体大厅](references/ui/manual/agent-manager/index.md)。
- 安装、绑定与管理技能：[技能管理](references/ui/manual/skill-manager/index.md)。
- 导入知识文档与检索：[知识资料库](references/ui/manual/knowledge-base/index.md)。让智能体使用这些资料，还需完成[资料库授权](references/ui/manual/agent-manager/tasks/grant-knowledge.md)。
- 生成图片、视频、语音和音乐，查看任务或复用成品：[媒体生成中心](references/ui/manual/media-generator/index.md)。
- 查其他模块或移动端教程：[用户文档目录](references/docs/index.md)、[移动端 LLM 对话](references/docs/user-guide/mobile/llm-chat.md)。
- 编写可导入的智能体配置：[配置作者说明](references/docs/user-guide/tools/llm-chat/agents/config-format.md)，[智能体字段与工具开关](references/api/src/shared/agents/types.md)，[关联类型与默认值](references/api/index.md)。导入操作见[导入智能体配置](references/ui/manual/agent-manager/tasks/import-agents.md)。

## 按问题读取

使用 `skill_get` 返回的技能实际目录作为根目录。启用了文件交互工具时，用 `aio-file-operator.search_content` 搜索 `references/` 下的 Markdown：`query` 填功能名、界面文字或字段名，`extensions` 设为 `["md"]`。它按字面匹配，可以换关键词或缩小到对应模块。

先读对应模块的导航和匹配的任务页，按需搜索其他章节。搜索返回相对路径和行号，用 `aio-file-operator.read_file` 读取命中章节及其前后条件。任务页通常可以整篇读；专题需要包含入口、前置条件、保存方式和相关确认。跨模块任务还需查后续模块的绑定、授权与保存步骤。搜索片段用于定位，判断操作前继续读完整说明。

已知路径时可用 `skill:system.skill_read_file`（`skill_id: "aio-guide"`，`path` 填上述相对路径）；目录浏览使用 `skill_list_dir`。文件搜索遇到路径权限限制时，沿导航用 Skill 文件读取继续查阅。各模块资料中的任务和专题按需展开。

## 给用户的结果

按照用户当前目标说明从哪里进入、怎样操作、何时生效，保留必需条件与可选增强的区别。普通操作问题优先使用界面名称和步骤，配置字段留给用户明确提出的配置编写任务。对删除、覆盖和批量修改，带上手册明确写出的影响范围。资料版本与现场界面存在差异时，以用户提供的界面状态核对，指出需要确认的选项。回答末尾用「查阅：章节名称」标明实际读取的主要章节。

创建配置时，先读配置作者说明，再按涉及的字段查类型参考。输出包含导入包外层声明的完整 YAML 和导入步骤；调整已有配置时保留用户提供的其他设定。Skill 绑定、工具权限和模型绑定按用户的实际需求配置。旧教程与本版本的类型或操作手册冲突时，按当前参考核对字段。
