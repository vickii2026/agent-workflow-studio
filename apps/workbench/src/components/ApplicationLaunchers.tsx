import { WorkflowLauncher } from '@agent-workflow-studio/workflow-sdk/react';
import type { WorkflowRun, WorkflowVersion } from '@agent-workflow-studio/workflow-sdk';

const applications: { id: string; flow: string; title: string; fields: Record<string, string> }[] = [
  { id: 'quiz-lab', flow: 'quiz-creation-demo', title: '测试题生成', fields: { theme: '测试题主题' } },
  { id: 'creative-lab', flow: 'creative-image-demo', title: 'AI 生图', fields: { theme: '创作主题' } },
  { id: 'config-review-demo', flow: 'config-review-flow', title: '配置审核', fields: { request: '配置需求' } },
  { id: 'incident-analysis-demo', flow: 'incident-analysis-flow', title: '研发故障分析', fields: { symptom: '故障现象' } },
];

export function ApplicationLaunchers({ accepted, canRun, onOpenRun }: { accepted: {workflowId: string; workflowVersionId: string}[]; canRun: boolean;
  onOpenRun: (run: WorkflowRun, version: WorkflowVersion) => void }) {
  const versions = new Map(accepted.map(v => [v.workflowId, v.workflowVersionId]));
  const available = applications.filter(a => versions.has(a.flow));
  return <main className="application-launchers">
    <header><h1>应用流程</h1></header>
    {available.map(a => <WorkflowLauncher key={versions.get(a.flow)} appId={a.id} workflowKey={a.flow}
      version={versions.get(a.flow)} title={a.title} fieldLabels={a.fields} canRun={canRun} onOpenRun={onOpenRun} />)}
    {!available.length && <p>暂无已验收的应用流程</p>}
  </main>;
}
