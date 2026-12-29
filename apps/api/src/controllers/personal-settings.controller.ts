import { NotProjectChange } from '../auth/project-operation';
import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { PersonalSettingsResource } from '@hey-hey/contracts/api/models';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OrganizationGuard } from '../auth/guards/organization.guard';
import { ProjectAccessGuard } from '../auth/guards/project-access.guard';
import { PersonalSettingsService } from '../services/personal-settings/personal-settings.service';
import { ProjectId, UserId } from '../types';

@ApiTags('User Settings')
@NotProjectChange('personalState')
@Controller('api/v1/me/settings/:family')
@UseGuards(JwtAuthGuard)
export class AccountSettingsController {
  public constructor(private readonly settings: PersonalSettingsService) {}

  @Get()
  public get(
    @CurrentUser('userId') userId: UserId,
    @Param('family') family: string,
  ): Promise<PersonalSettingsResource> {
    return this.settings.get(userId, { type: 'account' }, family);
  }

  @Put()
  public replace(
    @CurrentUser('userId') userId: UserId,
    @Param('family') family: string,
    @Body() body: unknown,
  ): Promise<PersonalSettingsResource> {
    return this.settings.replace(userId, { type: 'account' }, family, body);
  }
}

@ApiTags('User Settings')
@NotProjectChange('personalState')
@Controller(
  'api/v1/organizations/:organizationId/projects/:projectId/me/settings/:family',
)
@UseGuards(JwtAuthGuard, OrganizationGuard, ProjectAccessGuard)
export class ProjectPersonalSettingsController {
  public constructor(private readonly settings: PersonalSettingsService) {}

  @Get()
  public get(
    @CurrentUser('userId') userId: UserId,
    @Param('projectId') projectId: ProjectId,
    @Param('family') family: string,
  ): Promise<PersonalSettingsResource> {
    return this.settings.get(userId, { type: 'project', projectId }, family);
  }

  @Put()
  public replace(
    @CurrentUser('userId') userId: UserId,
    @Param('projectId') projectId: ProjectId,
    @Param('family') family: string,
    @Body() body: unknown,
  ): Promise<PersonalSettingsResource> {
    return this.settings.replace(
      userId,
      { type: 'project', projectId },
      family,
      body,
    );
  }
}
