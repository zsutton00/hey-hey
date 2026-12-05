import { ExternalRecordCurrentSourceService } from 'src/services/external-records/external-record-current-source.service';
import { ExternalRecordId, OrganizationId, ProjectId } from 'src/types';
import { ExternalRecordController } from '../external-record.controller';
import { ExternalRecordService } from '../external-record.service';

describe('ExternalRecordController current-source', () => {
  it('forwards the path scope and returns the retrieved source', async () => {
    const source = { type: 'GITHUB_PULL_REQUEST' };
    const currentSources = {
      getCurrentSource: jest.fn().mockResolvedValue(source),
    };
    const controller = new ExternalRecordController(
      {} as ExternalRecordService,
      currentSources as unknown as ExternalRecordCurrentSourceService,
    );

    const result = await controller.getCurrentSource(
      'org-1' as OrganizationId,
      'project-1' as ProjectId,
      'record-1' as ExternalRecordId,
    );

    expect(currentSources.getCurrentSource).toHaveBeenCalledWith(
      'org-1',
      'project-1',
      'record-1',
    );
    expect(result).toBe(source);
  });
});
