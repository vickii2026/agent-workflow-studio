import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable,
  SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const AUTH = 'STUDIO_AUTH';
export const Access = (role: 'public' | 'viewer' | 'runner' | 'operator' | 'admin') => SetMetadata('access', role);

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: any, @Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.get<string>('access', context.getHandler()) ?? 'admin';
    if (required === 'public') return true;
    const request = context.switchToHttp().getRequest();
    const result = this.auth.authorize(request.headers, request.method, required);
    if (!result.ok && result.code === 'UNAUTHENTICATED') throw new UnauthorizedException({ code: result.code });
    if (!result.ok) throw new ForbiddenException({ code: result.code });
    request.studioRole = result.role;
    request.studioTenantId = result.tenantId;
    return true;
  }
}
