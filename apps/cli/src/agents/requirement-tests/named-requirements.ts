import { isAxiosError } from 'axios';
import { z } from 'zod/v4';
import {
  NotLiveFeatureError,
  TestAuthoringContextReader,
  type TestAuthoringDeps,
  type TestAuthoringScope,
} from '../test-authoring/test-authoring-context';
import type { AuthoringFeature, AuthoringRequirement } from '../test-authoring/test-drafts';
import { messageOf } from './requirement-coverage';

export const requirementRefSchema = z.strictObject({
  featureId: z.uuid(),
  requirementId: z.uuid(),
});

/** A requirement an agent named: the Feature it sits on and its ID there. */
export type RequirementRef = z.infer<typeof requirementRefSchema>;

export interface NamedRequirement {
  featureId: string;
  featureName: string;
  requirement: AuthoringRequirement;
}

export interface NamedRequirements {
  requirements: NamedRequirement[];
  /** Entries that are not on a live Feature, for the agent to correct. */
  notFound: (RequirementRef & { reason: string })[];
  /** Features that failed to load, with the entries left unread. */
  unreadable: { featureId: string; reason: string; refs: RequirementRef[] }[];
}

export const refKey = ({ featureId, requirementId }: RequirementRef): string =>
  `${featureId}:${requirementId}`;

export const uniqueRefs = (refs: readonly RequirementRef[]): RequirementRef[] => [
  ...new Map(refs.map((ref) => [refKey(ref), ref])).values(),
];

/**
 * Reads each named requirement from its own Feature. One bad entry or Feature never stops the
 * others; both are logged with their cause.
 */
export const readNamedRequirements = async (
  refs: readonly RequirementRef[],
  scope: TestAuthoringScope,
  deps: TestAuthoringDeps,
): Promise<NamedRequirements> => {
  const reader = new TestAuthoringContextReader(scope, deps);
  const result: NamedRequirements = { requirements: [], notFound: [], unreadable: [] };
  const reject = (ref: RequirementRef, reason: string) => {
    result.notFound.push({ ...ref, reason });
    deps.logger.warn('requirement_tests.requirement_not_found', {
      runId: scope.runId,
      ...ref,
      reason,
    });
  };

  const byFeature = new Map<string, RequirementRef[]>();
  for (const ref of uniqueRefs(refs)) {
    byFeature.set(ref.featureId, [...(byFeature.get(ref.featureId) ?? []), ref]);
  }

  for (const [featureId, named] of byFeature) {
    let feature: AuthoringFeature;
    try {
      const target = await reader.readTarget(featureId);
      if (target.type !== 'FEATURE') {
        named.forEach((ref) => reject(ref, 'the item is not a Feature'));
        continue;
      }
      feature = reader.readFeature(target);
    } catch (error) {
      const missing =
        error instanceof NotLiveFeatureError ||
        (isAxiosError(error) && error.response?.status === 404);
      if (missing) {
        named.forEach((ref) => reject(ref, 'no live Feature in this project has that ID'));
        continue;
      }
      const reason = messageOf(error);
      result.unreadable.push({ featureId, reason, refs: named });
      deps.logger.warn('requirement_tests.feature_unreadable', {
        runId: scope.runId,
        featureId,
        requirementIds: named.map(({ requirementId }) => requirementId),
        reason,
      });
      continue;
    }

    for (const ref of named) {
      const requirement = feature.requirements.find(({ id }) => id === ref.requirementId);
      if (requirement) {
        result.requirements.push({ featureId, featureName: feature.name, requirement });
      } else {
        reject(ref, 'that Feature has no requirement with this ID');
      }
    }
  }
  return result;
};
