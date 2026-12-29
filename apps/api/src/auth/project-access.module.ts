import { ProjectMembershipRevocationService } from '../core/websockets/project-membership-revocation.service';
import { RedisModule } from '../core/redis/redis.module';
import { Global, Module } from '@nestjs/common';
import { ProjectAccessGuard } from './guards/project-access.guard';
import { ProjectRoleGuard } from './guards/project-role.guard';
import { ProjectResourceAccessService } from './services/project-resource-access.service';
import { PrismaModule } from '../prisma/prisma.module';
import { ProjectAccessService } from './services/project-access.service';

@Global()
@Module({
  imports: [PrismaModule, RedisModule],
  providers: [
    ProjectAccessService,
    ProjectResourceAccessService,
    ProjectAccessGuard,
    ProjectRoleGuard,
    ProjectMembershipRevocationService,
  ],
  exports: [
    ProjectAccessService,
    ProjectResourceAccessService,
    ProjectAccessGuard,
    ProjectRoleGuard,
    ProjectMembershipRevocationService,
  ],
})
export class ProjectAccessModule {}
