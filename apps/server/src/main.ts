import 'reflect-metadata';
import { Body, Controller, Get, HttpException, Inject, Module, Param, Post, Query, Req, Res } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Sequelize } from 'sequelize';
import { createConnection, createStore } from './mysql-store.mjs';
import { createWorkflowService, publicError } from './workflow-service.mjs';
import { createAuth } from './auth.mjs';
import { Access, AccessGuard, AUTH } from './access.guard.js';

const DB = 'WORKFLOW_DB';
const WORKFLOWS = 'WORKFLOW_SERVICE';
type AssetContent = { mimeType: string; kind: string; assetId: string; body: Buffer };
type StudioRequest = IncomingMessage & { studioRole?: string; studioTenantId?: string };
const tenant = (request: StudioRequest) => {
  if (!request.studioTenantId) throw new HttpException({ code: 'UNAUTHENTICATED' }, 401);
  return request.studioTenantId;
};

@Controller('api')
class WorkflowController {
  constructor(@Inject(WORKFLOWS) private readonly service: ReturnType<typeof createWorkflowService>,
    @Inject(AUTH) private readonly auth: ReturnType<typeof createAuth>) {}

  private async result<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof HttpException) throw error;
      const response = publicError(error);
      throw new HttpException(response.body, response.status);
    }
  }

  @Access('public') @Get('health') health() { return { ok: true }; }
  @Access('public') @Post('session/guest') guest(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse) {
    const session = this.auth.bootstrap(req.headers);
    if (!session) throw new HttpException({ code: 'ORIGIN_FORBIDDEN' }, 403);
    if (session.cookie) res.setHeader('Set-Cookie', session.cookie);
    res.setHeader('Cache-Control', 'no-store');
    return { role: session.role, tenantId: session.tenantId };
  }
  @Access('public') @Post('session') login(@Body() body: { token?: string }, @Req() req: IncomingMessage,
    @Res({ passthrough: true }) res: ServerResponse) {
    const session = this.auth.login(body?.token, req.headers, req.socket.remoteAddress ?? 'local');
    if (!session) throw new HttpException({ code: 'LOGIN_REJECTED' }, 401);
    res.setHeader('Set-Cookie', session.cookie);
    return { role: session.role, tenantId: session.tenantId };
  }
  @Access('viewer') @Get('session') session(@Req() req: IncomingMessage) {
    const result = this.auth.authorize(req.headers, 'GET', 'viewer');
    return { role: result.role, tenantId: result.tenantId };
  }
  @Access('viewer') @Post('session/logout') logout(@Res({ passthrough: true }) res: ServerResponse) {
    res.setHeader('Set-Cookie', this.auth.clearCookie());
    return { ok: true };
  }
  @Access('viewer')
  @Get('catalog') catalog() { return { applications: this.service.catalog() }; }
  @Access('viewer')
  @Get('assets') assets(@Req() req: StudioRequest, @Query('kind') kind?: string) {
    return this.result(async () => ({ assets: await this.service.listAssets(kind, tenant(req)) }));
  }
  @Access('viewer')
  @Get('assets/:id') asset(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(async () => {
      const { body, ...metadata } = await this.service.getAsset(id, tenant(req));
      return metadata;
    });
  }
  @Access('viewer')
  @Get('assets/:id/content') async assetContent(@Param('id') id: string, @Req() req: StudioRequest,
    @Query('download') download: string | undefined,
    @Res() res: ServerResponse) {
    const asset = await this.result(async () => await this.service.getAsset(id, tenant(req)) as AssetContent);
    const extension = asset.mimeType === 'image/png' ? 'png' : asset.mimeType === 'image/jpeg' ? 'jpg'
      : asset.mimeType === 'image/webp' ? 'webp' : 'json';
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', asset.body.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${download === '1' || asset.kind === 'quiz' ? 'attachment' : 'inline'}; filename="${asset.kind}-${asset.assetId}.${extension}"`);
    res.end(asset.body);
  }
  @Access('viewer')
  @Get('workflows/versions') versions(@Req() req: StudioRequest) { return this.result(async () => ({
    versions: await this.service.listVersions(req.studioRole === 'guest', req.studioRole === 'guest') })); }
  @Access('viewer')
  @Get('workflows/accepted') accepted(@Req() req: StudioRequest) { return this.result(async () => ({
    versions: await this.service.listVersions(true, req.studioRole === 'guest') })); }
  @Access('viewer')
  @Get('workflows/versions/:id') version(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(async () => {
      if (req.studioRole === 'guest' && !(await this.service.listVersions(true, true)).some(v => v.workflowVersionId === id)) {
        throw new HttpException({ code: 'VERSION_NOT_FOUND' }, 404);
      }
      return this.service.getVersion(id);
    });
  }
  @Access('admin')
  @Post('workflows/validate') validate(@Body() body: { workflow: unknown }) {
    return this.result(async () => {
      const plan = await this.service.validate(body?.workflow);
      return { workflowId: plan.workflowId, order: plan.order, layers: plan.layers, contentHash: plan.contentHash };
    });
  }
  @Access('admin')
  @Post('workflows/publish') publish(@Body() body: { workflow: unknown }) {
    return this.result(() => this.service.publish(body?.workflow));
  }
  @Access('runner')
  @Post('runs') run(@Body() body: { workflowVersionId: string; inputs: unknown }, @Req() req: StudioRequest) {
    return this.result(() => this.service.startRun(body, tenant(req)));
  }
  @Access('viewer')
  @Get('runs') runs(@Req() req: StudioRequest) { return this.result(async () => ({ runs: await this.service.listRuns(tenant(req)) })); }
  @Access('viewer')
  @Get('runs/:id') runStatus(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(() => this.service.getRun(id, tenant(req)));
  }
  @Access('viewer')
  @Get('runs/:id/events') events(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(async () => ({ events: await this.service.listRunEvents(id, tenant(req)) }));
  }
  @Access('viewer')
  @Get('runs/:id/trace') trace(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(async () => ({ spans: await this.service.getTrace(id, tenant(req)) }));
  }
  @Access('viewer')
  @Get('runs/:id/nodes') nodes(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(async () => ({ nodes: await this.service.listNodeRuns(id, tenant(req)) }));
  }
  @Access('operator')
  @Post('runs/:id/decision') decision(@Param('id') id: string,
    @Body() body: { approvalId: string; requestId: string; decision: 'approve' | 'reject';
      candidateHash: string; baselineVersion: number }, @Req() req: StudioRequest) {
    return this.result(() => this.service.decideRun(id, body, req.studioRole, tenant(req)));
  }
  @Access('runner')
  @Post('runs/:id/retry') retry(@Param('id') id: string, @Body() body: { mode?: 'snapshot' | 'latest' }, @Req() req: StudioRequest) {
    return this.result(() => this.service.retryRun(id, body, tenant(req)));
  }
  @Access('runner')
  @Post('runs/:id/resume') resume(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(() => this.service.resumeRun(id, tenant(req)));
  }
  @Access('runner')
  @Post('runs/:id/cancel') cancel(@Param('id') id: string, @Req() req: StudioRequest) {
    return this.result(() => this.service.cancelRun(id, tenant(req)));
  }
}

@Module({
  controllers: [WorkflowController],
  providers: [
    { provide: AUTH, useFactory: () => createAuth(process.env) },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: DB, useFactory: async () => {
      const connection = createConnection(process.env);
      await connection.authenticate();
      return connection;
    } },
    { provide: WORKFLOWS, inject: [DB], useFactory: (connection: Sequelize) => createWorkflowService(createStore(connection)) },
  ],
})
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
app.enableShutdownHooks();
const port = Number(process.env.PORT ?? 4346);
await app.listen(port, '127.0.0.1');
process.stdout.write(`Workflow API http://127.0.0.1:${port}\n`);
