import { isAxiosError } from 'axios';
import { z } from 'zod/v4';
import type { TaskResponseDto } from '@hey-hey/contracts/api/models';
import {
  NotLiveFeatureError,
  TestAuthoringContextReader,
  type TestAuthoringDeps,
  type TestAuthoringScope,
} from '../test-authoring/test-authoring-context';
import { MOCKUP_TYPE_KEY } from '../test-authoring/test-drafts';
import { messageOf } from './requirement-coverage';

export const mockupRefSchema = z.strictObject({
  featureId: z.uuid().describe('The Feature the Mockup shows.'),
  mockupId: z.uuid(),
});

/** A Mockup an agent named, with the Feature it judged the Mockup to show. */
export type MockupRef = z.infer<typeof mockupRefSchema>;

export interface NamedMockup extends MockupRef {
  /** Null when the Mockup or its Feature could not be read. */
  name: string | null;
  featureName: string | null;
  testsNotWanted?: TaskResponseDto['testsNotWanted'];
  /** Why it could not be read; it stays on the list. */
  unreadable?: string;
}

export interface NamedMockups {
  mockups: NamedMockup[];
  /** Entries that are not a live Mockup on a live Feature, for the agent to correct. */
  notFound: (MockupRef & { reason: string })[];
}

export const uniqueMockups = (refs: readonly MockupRef[]): MockupRef[] => [
  ...new Map(refs.map((ref) => [ref.mockupId, ref])).values(),
];

/**
 * Reads each named Mockup on its own, so one that cannot be read affects only
 * its own row. Both outcomes are logged with their cause.
 */
export const readNamedMockups = async (
  refs: readonly MockupRef[],
  scope: TestAuthoringScope,
  deps: TestAuthoringDeps,
): Promise<NamedMockups> => {
  const reader = new TestAuthoringContextReader(scope, deps);
  const result: NamedMockups = { mockups: [], notFound: [] };
  const reject = (ref: MockupRef, reason: string) => {
    result.notFound.push({ ...ref, reason });
    deps.logger.warn('requirement_tests.mockup_not_found', {
      runId: scope.runId,
      featureId: ref.featureId,
      mockupId: ref.mockupId,
      reason,
    });
  };

  for (const { featureId, mockupId } of uniqueMockups(refs)) {
    const ref = { featureId, mockupId };
    try {
      const mockup = await reader.readTarget(mockupId);
      if (mockup.type !== MOCKUP_TYPE_KEY) {
        reject(ref, 'the item is not a Mockup');
        continue;
      }
      const feature = await reader.readTarget(featureId);
      if (feature.type !== 'FEATURE') {
        reject(ref, 'the item named as its Feature is not a Feature');
        continue;
      }
      result.mockups.push({
        ...ref,
        name: mockup.name,
        featureName: feature.name,
        testsNotWanted: mockup.testsNotWanted,
      });
    } catch (error) {
      const missing =
        error instanceof NotLiveFeatureError ||
        (isAxiosError(error) && error.response?.status === 404);
      if (missing) {
        reject(ref, 'no live Mockup and Feature in this project have those IDs');
        continue;
      }
      const reason = messageOf(error);
      result.mockups.push({ ...ref, name: null, featureName: null, unreadable: reason });
      deps.logger.warn('requirement_tests.mockup_unreadable', {
        runId: scope.runId,
        featureId,
        mockupId,
        reason,
      });
    }
  }
  return result;
};
