import { createWarmWorkItemTypeRegistryWithCustomTypes } from '../../../test/setup/work-item-type-registry.fixture';
import { WorkItemTypeListingController } from '../work-item-type.controller';
import type { ProjectId } from '../../types';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111' as ProjectId;

describe('WorkItemTypeListingController', () => {
  it('lists every project type with its listed fields and no authoring text', async () => {
    const registry = await createWarmWorkItemTypeRegistryWithCustomTypes([
      { typeKey: 'initiative', projectId: PROJECT_ID },
      {
        typeKey: 'retired',
        projectId: PROJECT_ID,
        lifecycleStatus: 'archived',
      },
    ]);

    const listing = new WorkItemTypeListingController(registry).findMany(
      PROJECT_ID,
    );
    const full = registry.getDefinitions(PROJECT_ID);

    expect(listing.map((type) => type.definition.key)).toEqual(
      full.map((type) => type.definition.key),
    );
    expect(listing.map((type) => type.definition.key)).toContain('initiative');
    listing.forEach((type, index) => {
      const { definition, ...registration } = full[index];
      expect(type).toMatchObject(registration);
      expect(type.definition).toMatchObject({
        name: definition.name,
        statuses: definition.statuses,
        capabilities: definition.capabilities,
      });
    });
    expect(
      listing.find((type) => type.definition.key === 'retired')?.status,
    ).toBe('ARCHIVED');
    expect(JSON.stringify(full)).toMatch(/writingStandard/);
    expect(JSON.stringify(listing)).not.toMatch(
      /"(sections|writingStandards?|sessionRoleGuidance|maintenanceGuidance)"/,
    );
  });
});
