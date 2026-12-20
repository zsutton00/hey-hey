import { validateTestRequirementCitationsContent } from '../test-requirement-citations.validator';
import { WorkItemTypeEffectiveSource } from '@hey-hey/contracts/api/models';
import {
  compareTestTreeOrder,
  isBuiltInTestType,
  isTestSuite,
  leafTestIdsInTreeOrder,
} from '../test-suite';

const FEATURE_A = '11111111-1111-4111-8111-111111111111';
const FEATURE_B = '22222222-2222-4222-8222-222222222222';
const REQ_1 = '33333333-3333-4333-8333-333333333333';
const REQ_2 = '44444444-4444-4444-8444-444444444444';

describe('Test requirement citations', () => {
  it('accepts citations from more than one Feature and keeps their order', () => {
    const result = validateTestRequirementCitationsContent({
      citations: [
        { featureId: FEATURE_B, requirementId: REQ_2 },
        { featureId: FEATURE_A, requirementId: REQ_1 },
      ],
    });

    expect(result).toMatchObject({ success: true });
    expect(result.success && JSON.parse(result.canonicalContent)).toEqual({
      citations: [
        { featureId: FEATURE_B, requirementId: REQ_2 },
        { featureId: FEATURE_A, requirementId: REQ_1 },
      ],
    });
  });

  it('rejects free text and a requirement cited twice', () => {
    expect(
      validateTestRequirementCitationsContent('The login requirement'),
    ).toMatchObject({ success: false });
    expect(
      validateTestRequirementCitationsContent({
        citations: [
          { featureId: FEATURE_A, requirementId: REQ_1 },
          { featureId: FEATURE_A, requirementId: REQ_1 },
        ],
      }),
    ).toMatchObject({ success: false });
  });
});

describe('Test suites and tree order', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 24, 10, minute));
  const leaf = (id: string, minute: number) => ({
    id,
    createdAt: at(minute),
    children: [],
  });

  it('treats a Test with children as a suite and one without as a leaf', () => {
    expect(isTestSuite(0)).toBe(false);
    expect(isTestSuite(2)).toBe(true);
  });

  it('lists leaves in creation order at every level, independent of input order', () => {
    const nested = {
      id: 'nested',
      createdAt: at(2),
      children: [leaf('n-b', 6), leaf('n-a', 5)],
    };
    const root = {
      id: 'root',
      createdAt: at(0),
      children: [leaf('last', 9), nested, leaf('first', 1)],
    };

    expect(leafTestIdsInTreeOrder(root)).toEqual([
      'first',
      'n-a',
      'n-b',
      'last',
    ]);
  });

  it('orders siblings that share a timestamp by id, never by name', () => {
    const tie = at(5);
    const siblings = [
      { id: 'b-2', createdAt: tie },
      { id: 'a-1', createdAt: tie },
      { id: 'c-0', createdAt: at(1) },
    ];

    expect(
      [...siblings].sort(compareTestTreeOrder).map((node) => node.id),
    ).toEqual(['c-0', 'a-1', 'b-2']);
  });

  it('is the built-in Test type only by its canonical definition', () => {
    const { Canonical, CanonicalOverride, ProjectCustom } =
      WorkItemTypeEffectiveSource;

    expect(isBuiltInTestType('TEST', Canonical)).toBe(true);
    expect(isBuiltInTestType('TEST', CanonicalOverride)).toBe(true);
    expect(isBuiltInTestType('TEST', ProjectCustom)).toBe(false);
    expect(isBuiltInTestType('TEST', undefined)).toBe(false);
    expect(isBuiltInTestType('STANDARD', Canonical)).toBe(false);
  });
});
