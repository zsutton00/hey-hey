import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { ExternalRecordAssociationService } from './external-record-association.service';
import { ExternalRecordService } from './external-record.service';
import { GitHubRecordProjector } from './github-record-projector.service';

@Module({
  imports: [PrismaModule],
  providers: [
    ExternalRecordService,
    ExternalRecordAssociationService,
    GitHubRecordProjector,
  ],
  exports: [ExternalRecordService, GitHubRecordProjector],
})
export class ExternalRecordsModule {}
