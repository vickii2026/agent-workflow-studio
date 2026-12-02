# Workflow SDK

同源浏览器宿主的运行客户端。凭证由服务端签发的 HttpOnly 会话携带；SDK 不保存模型密钥，不在浏览器编译流程。包使用本地工作区或 tarball 分发，未发布到公共包仓库。

| 入口 | 用途 |
| --- | --- |
| `@agent-workflow-studio/workflow-sdk` | ESM，无 React 依赖。解析应用与版本、启动 Run、轮询和操作。 |
| `@agent-workflow-studio/workflow-sdk/react` | React 19 宿主可选；`WorkflowLauncher` 渲染简单输入表单及运行操作。复杂输入由宿主提供。 |
| `dist/studio.umd.cjs` | 无构建宿主：用普通 script 标签加载并以 JavaScript MIME 类型提供，使用全局 `WorkflowStudio.openWorkflow`。不含 React UI。 |

已验收该流程、已有 operator 会话的 ESM 宿主：

```js
import { openWorkflow } from '@agent-workflow-studio/workflow-sdk';

const run = await openWorkflow({
  appId: 'incident-analysis-demo', workflowKey: 'incident-analysis-flow',
  inputs: { symptom: 'synthetic latency spike' }
});
const state = await run.watch({ onUpdate: value => console.log(value.status) });
console.log(run.runId, state.status);
```

从服务端已验收目录选择版本；指定未验收或已被替代的版本不能由此入口启动；Run 创建后不跟随版本漂移。轮询遇审批或中断会返回当前状态，不等于成功完成。中止 `watch({signal})` 只停止观察；`run.cancel()` 才向服务端请求取消。批准时传入用户刚刚审阅的 `approval` 快照，服务端再次核对。相同请求重发时应复用同一个决定请求 ID。

从仓库根目录执行 `pnpm build:sdk` 和 `pnpm smoke:sdk`：后者将真实 tarball 解包到临时宿主，检查 ESM 请求、React 导入、UMD 全局和声明文件。构建归档可用 `pnpm --filter @agent-workflow-studio/workflow-sdk pack`，不需要发布到公共仓库。
