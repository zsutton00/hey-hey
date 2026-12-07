import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ExternalRecordCurrentSourceDto,
  ExternalRecordDto,
  ExternalRecordListResponseDto,
  ExternalRecordProvider,
  ExternalRecordType,
} from '@hey-hey/contracts/api/models';
import { BadRequestException } from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { OrganizationGuard } from 'src/auth/guards/organization.guard';
import { ProjectAccessGuard } from 'src/auth/guards/project-access.guard';
import { ExternalRecordId, OrganizationId, ProjectId } from 'src/types';
import { ExternalRecordCurrentSourceService } from 'src/services/external-records/external-record-current-source.service';
import { ExternalRecordService } from './external-record.service';

const PROVIDERS = new Set<string>(Object.values(ExternalRecordProvider));
const RECORD_TYPES = new Set<string>(Object.values(ExternalRecordType));

@Controller(
  'api/v1/organizations/:organizationId/projects/:projectId/external-records',
)
@UseGuards(JwtAuthGuard, OrganizationGuard, ProjectAccessGuard)
export class ExternalRecordController {
  constructor(
    private readonly externalRecords: ExternalRecordService,
    private readonly currentSources: ExternalRecordCurrentSourceService,
  ) {}

  @Get()
  async listExternalRecords(
    @Param('organizationId') organizationId: OrganizationId,
    @Param('projectId') projectId: ProjectId,
    @Query('provider') provider?: string,
    @Query('recordType') recordType?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('query') query?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<ExternalRecordListResponseDto> {
    if (provider !== undefined && !PROVIDERS.has(provider)) {
      throw new BadRequestException(`Unsupported provider: ${provider}`);
    }
    if (recordType !== undefined && !RECORD_TYPES.has(recordType)) {
      throw new BadRequestException(`Unsupported recordType: ${recordType}`);
    }

    return this.externalRecords.list(organizationId, projectId, {
      provider: provider as ExternalRecordProvider | undefined,
      recordType: recordType as ExternalRecordType | undefined,
      startDate,
      endDate,
      query,
      cursor,
      limit: limit === undefined ? undefined : Number(limit),
    });
  }

  @Get(':externalRecordId')
  async findOneExternalRecord(
    @Param('organizationId') organizationId: OrganizationId,
    @Param('projectId') projectId: ProjectId,
    @Param('externalRecordId', ParseUUIDPipe)
    externalRecordId: ExternalRecordId,
  ): Promise<ExternalRecordDto> {
    return this.currentSources.findRecord(
      organizationId,
      projectId,
      externalRecordId,
    );
  }

  @Get(':externalRecordId/current-source')
  async getCurrentSource(
    @Param('organizationId') organizationId: OrganizationId,
    @Param('projectId') projectId: ProjectId,
    @Param('externalRecordId', ParseUUIDPipe)
    externalRecordId: ExternalRecordId,
  ): Promise<ExternalRecordCurrentSourceDto> {
    return this.currentSources.getCurrentSource(
      organizationId,
      projectId,
      externalRecordId,
    );
  }
}
