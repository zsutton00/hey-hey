import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  PROJECT_OPERATION_KEY,
  type ProjectChangeRule,
  type ProjectOperationRule,
} from '../project-operation';
import { ProjectAccessService } from '../services/project-access.service';
import { ProjectResourceAccessService } from '../services/project-resource-access.service';

type AuthenticatedRequest = Request & { user?: { userId?: string } };

const READ_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Refuses project changes by anyone whose current role only lets them read.
 *
 * Refusal is the default: a new operation is treated as a project change until
 * it is marked otherwise (see project-operation.ts). The role is read from the
 * database on every request, so a role change applies to the next one.
 *
 * Runs after authentication and before the route's own access guards, which
 * still decide organization and project membership. `@Public()` routes keep
 * their own credential checks.
 */
@Injectable()
export class ProjectRoleGuard implements CanActivate {
  private readonly logger = new Logger(ProjectRoleGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly access: ProjectAccessService,
    private readonly resources: ProjectResourceAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http' || this.isPublic(context)) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rule = this.ruleFor(context, request);
    if (rule.kind === 'notProjectChange' || rule.readWhen?.(request)) {
      return true;
    }

    const userId = request.user?.userId;
    if (!userId) {
      throw new ForbiddenException('User not authenticated');
    }

    const operation = `${context.getClass().name}.${context.getHandler().name}`;
    const projectIds = await this.changedProjects(
      rule,
      request,
      userId,
      operation,
    );
    for (const projectId of projectIds) {
      await this.access.assertProjectRole(
        projectId,
        userId,
        rule.capability,
        operation,
      );
    }
    return true;
  }

  private isPublic(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? false
    );
  }

  private ruleFor(
    context: ExecutionContext,
    request: Request,
  ): ProjectOperationRule {
    const onHandler = this.reflector.get<ProjectOperationRule | undefined>(
      PROJECT_OPERATION_KEY,
      context.getHandler(),
    );
    if (onHandler) {
      return onHandler;
    }
    if (READ_METHODS.includes(request.method)) {
      return { kind: 'notProjectChange', reason: 'read' };
    }

    const onController = this.reflector.get<ProjectOperationRule | undefined>(
      PROJECT_OPERATION_KEY,
      context.getClass(),
    );
    return (
      onController ?? {
        kind: 'projectChange',
        capability: 'changeProjectContent',
      }
    );
  }

  private async changedProjects(
    rule: ProjectChangeRule,
    request: Request,
    userId: string,
    operation: string,
  ): Promise<string[]> {
    if (!rule.in) {
      return [this.idInAddress(request, 'projectId', userId, operation)];
    }

    const organizationId = this.idInAddress(
      request,
      'organizationId',
      userId,
      operation,
    );
    await this.access.assertOrganization(userId, organizationId);

    const projectIds = new Set<string>();
    for (const source of rule.in) {
      for (const { resource, id } of await source(request, this.resources)) {
        const owner = await this.resources.findOwningProject(
          organizationId,
          resource,
          id,
          userId,
        );
        if (!owner) {
          this.logger.warn('Project change refused: item not found', {
            userId,
            organizationId,
            operation,
            resource,
            id,
          });
          throw new NotFoundException('Resource not found');
        }
        if (owner.projectId) {
          projectIds.add(owner.projectId);
        }
      }
    }
    return [...projectIds];
  }

  private idInAddress(
    request: Request,
    name: 'projectId' | 'organizationId',
    userId: string,
    operation: string,
  ): string {
    const id = request.params[name];
    if (!id) {
      this.logger.error(
        'Project change refused: nothing says which project it changes',
        { userId, operation, missing: name },
      );
      throw new ForbiddenException('Insufficient permissions');
    }
    return id;
  }
}
