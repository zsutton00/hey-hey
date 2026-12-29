import { ProjectChange, bodyOf, isRecord } from '../auth/project-operation';
import { ProjectAccessGuard } from '../auth/guards/project-access.guard';
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OrganizationGuard } from '../auth/guards/organization.guard';
import { ControllerBindingOriginGuard } from '../common/guards/controller-binding-origin.guard';
import {
  HostActionCategory,
  PrepareControllerAuthorizationRequestDto,
  PrepareControllerAuthorizationResponseDto,
  ResolveControllerAuthorizationRequestDto,
  ResolveControllerAuthorizationResponseDto,
  SubmitControllerAuthorizedActionRequestDto,
  SubmitControllerAuthorizedActionResponseDto,
} from '@hey-hey/contracts/api/models';
import { ControllerAuthorizationService } from '../services/controller-authorization/controller-authorization.service';
import {
  ControllerBindingCookieService,
  readControllerBindingSecret,
} from '../services/controller-authorization/controller-binding-cookie.service';
import { OrganizationId, ProjectId, UserId } from '../types';
import type { Request, Response } from 'express';

/** Asking a paired computer to show its state changes nothing in the project. */
function isHostRead(action: unknown): boolean {
  return (
    isRecord(action) && action.actionCategory === HostActionCategory.CliRead
  );
}

function requestsHostRead(request: Request): boolean {
  return isHostRead(bodyOf(request).action);
}

/** The service refuses an intent that differs from the authorization it stored. */
function submitsHostRead(request: Request): boolean {
  const { assertion } = bodyOf(request);
  return isRecord(assertion) && isHostRead(assertion.intent);
}

@ApiTags('Controller Authorization')
@ApiBearerAuth()
@UseGuards(
  JwtAuthGuard,
  OrganizationGuard,
  ProjectAccessGuard,
  ControllerBindingOriginGuard,
)
@ProjectChange({ capability: 'runAgentSessions' })
@Controller(
  'api/v1/organizations/:organizationId/projects/:projectId/controller-authorizations',
)
export class ControllerAuthorizationController {
  constructor(
    private readonly controllerAuthorizationService: ControllerAuthorizationService,
    private readonly controllerBindingCookieService: ControllerBindingCookieService,
  ) {}

  @ProjectChange({ capability: 'runAgentSessions', readWhen: requestsHostRead })
  @Post('resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve matching active controller authorization' })
  @ApiResponse({ status: 200, type: Object })
  resolve(
    @Param('organizationId', new ParseUUIDPipe())
    organizationId: OrganizationId,
    @Param('projectId', new ParseUUIDPipe()) projectId: ProjectId,
    @CurrentUser('userId') userId: UserId,
    @Req() request: Request,
    @Body() body: ResolveControllerAuthorizationRequestDto,
  ): Promise<ResolveControllerAuthorizationResponseDto> {
    return this.controllerAuthorizationService.resolve({
      organizationId,
      projectId,
      userId,
      controllerBindingSecret: readControllerBindingSecret(request),
      input: body,
    });
  }

  @ProjectChange({ capability: 'runAgentSessions', readWhen: requestsHostRead })
  @Post('prepare')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Prepare one exact controller authorization' })
  @ApiResponse({ status: 200, type: Object })
  prepare(
    @Param('organizationId', new ParseUUIDPipe())
    organizationId: OrganizationId,
    @Param('projectId', new ParseUUIDPipe()) projectId: ProjectId,
    @CurrentUser('userId') userId: UserId,
    @Req() request: Request,
    @Body() body: PrepareControllerAuthorizationRequestDto,
  ): Promise<PrepareControllerAuthorizationResponseDto> {
    return this.controllerAuthorizationService.prepare({
      organizationId,
      projectId,
      userId,
      controllerBindingSecret: readControllerBindingSecret(request),
      input: body,
    });
  }

  @ProjectChange({ capability: 'runAgentSessions', readWhen: submitsHostRead })
  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit one controller-authorized host action' })
  @ApiResponse({ status: 200, type: Object })
  async submit(
    @Param('organizationId', new ParseUUIDPipe())
    organizationId: OrganizationId,
    @Param('projectId', new ParseUUIDPipe()) projectId: ProjectId,
    @CurrentUser('userId') userId: UserId,
    @Body() body: SubmitControllerAuthorizedActionRequestDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request?: Request,
  ): Promise<SubmitControllerAuthorizedActionResponseDto> {
    const result = await this.controllerAuthorizationService.submit({
      organizationId,
      projectId,
      userId,
      input: body,
      controllerBindingSecret: readControllerBindingSecret(request),
    });
    if (result.binding) {
      this.controllerBindingCookieService.set(
        response,
        result.binding.secret,
        result.binding.expiresAt,
      );
    }
    return result.response;
  }
}
