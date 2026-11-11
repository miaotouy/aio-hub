# 数据筛选工作台

## 分层

- `data-filter.presentation.ts` 注册工作台页面。
- `DataFilter.vue` 持有原始数据、筛选条件、统计与结果；JSON／YAML 解析后直接调用 `src/shared/tools/data-filter.ts` 的纯算法。
- `composables/useDataFilterConfig.ts` 经 `createConfigManager` 保存工作台预设和最近状态。

## 算法与交互

结构化筛选按数据路径取列表，组合条件并生成筛选数量；纯文本筛选按行处理，随机操作接受种子以复现结果。页面保留模式切换、条件编辑、预设管理、复制和发送到聊天。

筛选在用户工作台执行。专用后台服务与 Agent 调用入口已经下架，存量绑定提示用户在智能体设置中移除；已有配置和纯函数继续保留。
