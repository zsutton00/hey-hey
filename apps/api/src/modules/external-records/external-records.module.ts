import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { ExternalRecordAssociationService } from './external-record-association.service';
import { ExternalRecordService } from './external-record.service';
import { GitHubMergeProjector } from './github-merge-projector.service';

@Module({
  imports: [PrismaModule],
  providers: [
    ExternalRecordService,
    ExternalRecordAssociationService,
    GitHubMergeProjector,
  ],
  exports: [ExternalRecordService, GitHubMergeProjector],
})
export class ExternalRecordsModule {}
