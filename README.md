# Agent Workflow Studio

**把模型生成的候选内容，变成业务系统能验收、保存和追溯的结果。** Agent Workflow Studio 是一个可在受控单机部署的 AI 工作流平台：业务页面通过 SDK 发起任务，服务端运行固定版本的流程，工作台展示节点状态、失败原因和最终素材。

**技术栈：** React · NestJS 11 / Express · LangChain JS / LangGraph · MCP · Sequelize 6 / MySQL · pnpm monorepo

[看测试题案例](#案例从主题到可用题库) · [看架构取舍](#架构与取舍) · [本地运行](#本地运行) · [SDK 接入](packages/workflow-sdk/README.md)

## 案例：从主题到可用题库

[全部业务示例与运行入口](demos/README.md)

输入“周末旅行风格”，模型生成 7 道互动题，每题 4 个选项，分别映射到 4 个结果维度。对于展示题目和计算结果的业务页面，真正需要的不是一段通顺的文案，而是一份**可以正确计分的 JSON 素材**。

`主题 → 生成结构化草稿 → 定位违规字段 → 校验维度映射 → 保存素材`

例如，模型可能把同一题的两个选项都分到“探索型”。JSON 合法，每题也确实有四个选项，但业务计分已经失真。平台会在这次 Run 中留下 `DUPLICATE_DIMENSION /questions/0/options/1/dimension`，阻止该草稿入库。运营能定位到第 1 题第 2 个选项，开发能沿着同一 Run 核对生成结果；业务页面不必另写一套模型纠错逻辑。[流程定义](demos/quiz-demo/draft) · [校验器](demos/quiz-demo/src/validate.mjs) · [端到端测试](tools/demo-runtime.test.mjs)

**为什么不自动修好再发布？** 冲突在第 2 个选项被发现，不代表填错的一定是第 2 个。用同一套基准题的 7 个合成变体做配对实验：

| 验收口径 | 原样验收 | 尝试一次规则修复后 |
| --- | ---: | ---: |
| 结构和业务规则通过 | 2/7 | 5/7 |
| 通过且与原标注一致 | 1/7 | 3/7 |

修复后有两份草稿能计分，却没有恢复正确的维度映射。因此工作台**只诊断、拦截，不自动改题**；局部修复留在离线评测里。这是可复现的回归实验，不是线上准确率或人效指标。[评测方法与反例](docs/quiz-quality.md)

## 架构与取舍

```mermaid
flowchart LR
  Host[业务页面] --> SDK[Workflow SDK]
  SDK --> API[NestJS API]
  UI[React 运行工作台] --> API
  API --> Compiler[DSL 编译与版本发布]
  Compiler --> DB[(MySQL)]
  API --> Runtime[调度器与节点执行器]
  Runtime --> DB
  Runtime --> Gateway[模型网关]
  Runtime --> Agent[LangGraph Agent 节点]
  Agent --> Gateway
  Agent --> Tools
  Runtime --> Tools[工具注册表与 MCP]
```

**两层编排，各管一件事。** 外层调度器回答“哪些业务节点可以执行，进程重启后从哪里继续”，以 MySQL 检查点为准；内层 LangGraph 回答“当前 Agent 下一步调工具还是结束”，状态只在这次节点调用内有效。恢复并不保证从某一次模型对话中间继续。文本生成使用 LangChain 的模型适配器；工具执行仍经过服务端权限和 Schema 校验。

| 工程难点 | 实现与业务价值 |
| --- | --- |
| **流程可预测，模型仍有决策空间** | 外层 DAG 管依赖和有界并发，也支持按声明顺序推进。进入 Agent 节点后，模型才按工具反馈选择下一步；宿主限制工具、轮次、时长和用量。规则明确的出题流程不必为每一步支付一次模型决策的代价。[编译器](packages/workflow-core/src/compiler.mjs) · [Agent Loop](packages/agent-runtime/src/agent-loop.mjs) |
| **长任务中断，如何继续** | Run 固定流程版本，完成节点先提交检查点，再放行后继。刷新页面只重新观察同一个 Run；恢复沿用原 Run，失败重试创建关联的新 Run。审批绑定候选摘要和基线版本，避免用户批准的内容被替换。本地合成写入可按操作 ID 对账，外部模型调用不承诺恰好一次。[事务实现](apps/server/src/mysql-durability.mjs) · [数据库故障测试](tools/mysql-durability.test.mjs) |
| **模型切换不能放大故障和成本** | 文本模型的重试、退避和显式降级共用尝试次数与截止时间。请求前给输出预留上下文窗口，返回后按实际 usage 核算；未知费用不记为零。原生工具调用不会透明切换供应商重放。[网关策略](packages/model-gateway/src/policy.mjs) · [适配边界](docs/model-gateway.md) |
| **执行完成不等于任务做对** | Trace 串起 Run、节点、模型与工具调用；Eval 单独检查预期结果、实际选用的工具和执行证据。模型调用成功但选错工具，仍可判失败。[Trace](packages/node-runtime/src/trace.mjs) · [评分器](packages/eval-runtime/src/index.mjs) |
| **业务接入不等于下放权限** | SDK 提供无 React 依赖的 ESM 接口、可选 React 组件和 UMD 入口。浏览器不持有模型密钥；角色、租户过滤与审批在服务端核验。停止 SDK 轮询不等于取消服务端任务。[SDK 示例](packages/workflow-sdk/README.md) · [跨租户测试](tools/tenant-api.test.mjs) |

同一内核还承载两个不同场景：**创意图生成**把趋势证据、文案和 PNG 串成可下载素材；图片接口限流时，明确标记“文本模型设计、服务端绘制”的备用插画，不冒充图片模型直出。**内容提纲**允许模型规划最多 4 个文本子任务、同时执行最多 2 个，再按计划顺序汇总，而不是按网络返回顺序拼接。[创作运行测试](tools/demo-runtime.test.mjs) · [Plan 测试](tools/ordered-plan.test.mjs)

## 本地运行

需要 Node.js 22.12+、pnpm 10.34.5 和 Git。下面的默认路径**不需要模型密钥**：

```bash
pnpm install --frozen-lockfile
pnpm eval:quiz      # 复现上面的同题对照，逐条查看诊断与判分
pnpm eval:fixture   # 20 条合成任务，对照规则基线与脚本模型驱动的 Agent Loop
pnpm verify         # 自动化测试、类型检查、构建、SDK 独立宿主验包、公开内容检查
```

**要看完整 HTTP 路径：** 按[运行手册](docs/operations.md)配置独立 MySQL 并启动 API 和工作台。以访客身份运行免费示例 `read-only-review-demo`，输入 `{"request":"review this sample"}`。记下 Run ID，刷新并重新打开这次运行，核对版本、节点结果与 Trace。

**交付边界：** 这是一个可复验的单实例实现，非托管服务。真实文本或图片调用需服务端配置，可能计费；数据库集成测试需单独开启。未提供多实例执行租约、远端停算停费保证或线上业务收益数据。[部署与恢复](docs/operations.md) · [新增业务流程的方法](scripts/draft-builder.mjs)
