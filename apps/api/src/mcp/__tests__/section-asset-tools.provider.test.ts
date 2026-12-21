import {
  SectionAssetToolsProvider,
  getSectionAssetParameters,
} from '../tools/section-asset-tools.provider';
import type { TaskService } from '../../services/tasks/task.service';
import type { WorkItemTypeRegistryService } from '../../services/tasks/work-item-type-registry.service';

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_PROJECT_ID = '00000000-0000-4000-8000-000000000003';
const ITEM_ID = '00000000-0000-4000-8000-000000000010';

// Real images: a 2x2 PNG, a 1x1 baseline JPEG and a 2x2 lossy WebP.
const IMAGES = {
  'image/png':
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4zwAE/xkgFAAb8gP91pbyKwAAAABJRU5ErkJggg==',
  'image/jpeg':
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'image/webp':
    'UklGRj4AAABXRUJQVlA4IDIAAAAwAgCdASoCAAIAAgA0JaACdLoB+AADIPHOYAD++5+ul/n2n/U+q56/f/G7cYb70AAAAA==',
} as const;

const SECTION_DEFINITIONS = [
  { key: 'description', label: 'Description' },
  {
    key: 'concept_art',
    label: 'Concept art',
    kind: 'json',
    schemaRef: '#/components/schemas/ImageSectionContent',
  },
];

const request = {
  headers: { authorization: 'Bearer tok', 'x-project-id': PROJECT_ID },
  cookies: {},
  user: { userId: 'u1', currentOrgId: ORG_ID, orgMemberships: [] },
} as never;

const taskService = { findOneByOrganization: jest.fn() };
const registry = { getRulesForProject: jest.fn() };
const provider = new SectionAssetToolsProvider(
  taskService as unknown as TaskService,
  registry as unknown as WorkItemTypeRegistryService,
);

const storedItem = (
  conceptArt: string | null,
  projectId: string = PROJECT_ID,
) => ({
  id: ITEM_ID,
  type: 'game_character',
  projectId,
  sections: [
    { key: 'description', order: 0, materializedMarkdown: 'A knight.' },
    { key: 'concept_art', order: 1, materializedMarkdown: conceptArt },
  ],
});

const call = (sectionKey = 'concept_art') =>
  provider.getSectionAsset(
    getSectionAssetParameters.parse({ workItemId: ITEM_ID, sectionKey }),
    {} as never,
    request,
  );

describe('get_section_asset', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    registry.getRulesForProject.mockImplementation((type, projectId) =>
      type === 'game_character' && projectId === PROJECT_ID
        ? { sectionDefinitions: SECTION_DEFINITIONS }
        : undefined,
    );
  });

  it.each(Object.entries(IMAGES))(
    'returns the saved %s bytes exactly, as an image block',
    async (mimeType, data) => {
      taskService.findOneByOrganization.mockResolvedValue(
        storedItem(JSON.stringify({ mimeType, data })),
      );

      const result = await call();

      expect(result.isError).toBeUndefined();
      expect(result.content).toEqual([
        { type: 'image', data, mimeType },
        {
          type: 'text',
          text: JSON.stringify({
            mimeType,
            sizeBytes: Buffer.from(data, 'base64').length,
          }),
        },
      ]);
    },
  );

  it('reflects a replaced image on the next request', async () => {
    taskService.findOneByOrganization
      .mockResolvedValueOnce(
        storedItem(
          JSON.stringify({ mimeType: 'image/png', data: IMAGES['image/png'] }),
        ),
      )
      .mockResolvedValueOnce(
        storedItem(
          JSON.stringify({
            mimeType: 'image/webp',
            data: IMAGES['image/webp'],
          }),
        ),
      );

    await call();
    const replaced = await call();

    expect(replaced.content[0]).toEqual({
      type: 'image',
      data: IMAGES['image/webp'],
      mimeType: 'image/webp',
    });
  });

  it.each([
    ['a missing item', null, 'concept_art'],
    [
      'an item in another project',
      storedItem(
        JSON.stringify({ mimeType: 'image/png', data: IMAGES['image/png'] }),
        OTHER_PROJECT_ID,
      ),
      'concept_art',
    ],
    ['an unknown section key', storedItem(null), 'mood_board'],
    ['a text section', storedItem(null), 'description'],
    ['an empty image section', storedItem(''), 'concept_art'],
    ['a removed image', storedItem(null), 'concept_art'],
    [
      'stored content that is not a valid image',
      storedItem(
        JSON.stringify({
          mimeType: 'image/png',
          data: IMAGES['image/jpeg'],
        }),
      ),
      'concept_art',
    ],
  ])(
    'refuses %s without returning any image data',
    async (_case, item, key) => {
      taskService.findOneByOrganization.mockResolvedValue(item);

      const result = await call(key);

      expect(result.isError).toBe(true);
      expect(result.content.every((block) => block.type === 'text')).toBe(true);
      const text = JSON.stringify(result.content);
      for (const data of Object.values(IMAGES)) {
        expect(text).not.toContain(data.slice(0, 16));
      }
    },
  );

  it('gives a missing item and another project the same answer', async () => {
    taskService.findOneByOrganization.mockResolvedValueOnce(null);
    const missing = await call();
    taskService.findOneByOrganization.mockResolvedValueOnce(
      storedItem(
        JSON.stringify({ mimeType: 'image/png', data: IMAGES['image/png'] }),
        OTHER_PROJECT_ID,
      ),
    );
    const elsewhere = await call();

    expect(elsewhere).toEqual(missing);
  });
});
