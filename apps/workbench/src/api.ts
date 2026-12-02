const errors: Record<string, string> = {
  GUEST_CREATION_LIMIT: '本小时访客创作次数已用完，请下个整点后再试',
  INVALID_RUN_INPUT: '输入不符合流程 Schema',
  EXECUTOR_NOT_CONFIGURED: '该流程的节点执行器尚未接入',
  VERSION_NOT_FOUND: '流程版本不存在',
  RUN_NOT_ACTIVE: '运行已结束或不在当前服务实例',
  INTERNAL_ERROR: '服务端处理失败',
  UNAUTHENTICATED: '会话已失效，请重新登录',
  FORBIDDEN: '当前角色无权执行此操作',
  ORIGIN_FORBIDDEN: '请求来源不受信任',
  RUN_NOT_RECOVERABLE: '此运行不能恢复',
};

export async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  if (response.status === 401 && path !== 'session') window.dispatchEvent(new Event('studio-auth-expired'));
  if (!response.ok) throw new Error(errors[data.code] ?? data.code ?? '请求失败');
  return data as T;
}
