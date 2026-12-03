# 业务示例

| 示例 | 入口 | 运行方式 |
| --- | --- | --- |
| 互动测试题 | [流程草稿](quiz-demo/draft)、[确定性验收](quiz-demo/src/validate.mjs) | `pnpm demos:build` 编译；`pnpm eval:quiz` 离线对照 |
| 主题创意图 | [流程草稿](creative-demo/draft) | 工作台运行已验收版本，读取或下载生成素材 |
| 配置审核与故障分析 | [配置审核](config-review-demo/src/registration.mjs)、[故障分析](incident-analysis-agent/src/registration.mjs) | `pnpm demo` 验证两个注册并创建版本绑定，不调用模型 |
| 审批、Subflow、Plan、工具与多 Agent | [内置流程](catalog.mjs)、[只读 MCP 示例](read-only-mcp-server.mjs) | `pnpm db:seed` 发布；维护者验收后才进入访客目录 |

服务端与工作台放在 `apps/`；可复用内核在 `packages/`。离线评分器和自动化测试分别保留在 `eval/` 与 `tools/`。需要独立 MySQL 的操作见[运行说明](../docs/operations.md)。
