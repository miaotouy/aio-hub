# JSON 格式化工作台

## 分层与执行

- `json-formatter.presentation.ts` 注册页面入口。
- `JsonFormatter.vue` 持有输入、展开深度、结果与错误；输入变化经 300ms 防抖调用共享 `src/shared/tools/json-formatter.ts`。
- 共享纯函数负责解析、递归展开和格式化，返回 `FormatResult`。达到展开深度的对象使用紧凑格式，其余层级保持缩进。
- `logic/jsonFormatter.logic.ts` 负责平台文件读取和浏览器 File 输入；读取错误通过既有错误处理器返回页面。

## 工具范围

工作台保留手动格式化与文件交互。JSON 格式化已退出后台工具目录，存量 Agent 绑定提示用户在智能体设置中移除。工具算法可供前端直接复用。
