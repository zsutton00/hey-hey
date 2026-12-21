import { createHash } from 'crypto';
import { v5 as uuidv5 } from 'uuid';
import type {
  TestCheckedItem,
  TestCheckedItemSnapshot,
  TestItemCitation,
  TestRequirementCitation,
  TestRequirementCitations,
} from '@hey-hey/contracts/api/models';
import { AgentEdgeCategory } from '../../generated/graphs/model/agentEdgeCategory';
import { AgentEdgeEndpointEntityType } from '../../generated/graphs/model/agentEdgeEndpointEntityType';
import type { CreateAgentEdgeDto } from '../../generated/graphs/model/createAgentEdgeDto';
import { validateTestRequirementCitationsContent } from './test-requirement-citations.validator';

/** Section of a Test that lists what it checks. */
export const TEST_CHECKED_ITEMS_SECTION_KEY = 'requirements';

/**
 * Fixed namespace for CHECKS link identities. The computed id is the link's
 * provenance: a hand-made link between the same Test and item has a different
 * id and type, so keeping CHECKS links in step never touches it.
 */
export const TEST_CHECKS_EDGE_NAMESPACE =
  '3c0f5f8e-6a1d-5b7e-9c42-2f4d8e1a7b63';

export const TEST_CHECKS_EDGE_TYPE = 'CHECKS' as const;

export const TEST_CHECKS_EDGE_REASONING = 'Listed in what this Test checks.';

export type TestChecksEdge = {
  id: string;
  testId: string;
  targetId: string;
};

export type TestChecksEdgeDiff = {
  creates: TestChecksEdge[];
  deletes: TestChecksEdge[];
};

export function isRequirementEntry(
  entry: TestCheckedItem,
): entry is TestRequirementCitation {
  return 'requirementId' in entry;
}

export function isWholeItemEntry(
  entry: TestCheckedItem,
): entry is TestItemCitation {
  return 'itemId' in entry;
}

/** Identity of an entry; its snapshot is not part of it. */
export function checkedItemKey(entry: TestCheckedItem): string {
  return isRequirementEntry(entry)
    ? `requirement:${entry.featureId}:${entry.requirementId}`
    : `item:${entry.itemId}:${entry.part}`;
}

/**
 * The graph node a CHECKS link points at. A requirement has no node of its
 * own, so its link points at the Feature that carries it.
 */
export function checkedItemTargetId(entry: TestCheckedItem): string {
  return isRequirementEntry(entry) ? entry.featureId : entry.itemId;
}

export class TestCheckedItemsReadError extends Error {
  readonly code = 'invalid_test_checked_items';

  constructor(message: string) {
    super(message);
    this.name = 'TestCheckedItemsReadError';
  }
}

/**
 * Read a stored or proposed checked-item list. Absent content checks
 * nothing; content that fails the schema throws with the validator's reason.
 */
export function readTestCheckedItems(content: unknown): TestCheckedItem[] {
  if (content === undefined || content === null) {
    return [];
  }
  const result = validateTestRequirementCitationsContent(content);
  if (!result.success) {
    throw new TestCheckedItemsReadError(result.message);
  }
  return result.value.citations;
}

export function testChecksEdgeId(testId: string, targetId: string): string {
  return uuidv5(`${testId}:${targetId}`, TEST_CHECKS_EDGE_NAMESPACE);
}

function targetIds(entries: readonly TestCheckedItem[]): Set<string> {
  return new Set(entries.map(checkedItemTargetId));
}

function toEdge(testId: string, targetId: string): TestChecksEdge {
  return { id: testChecksEdgeId(testId, targetId), testId, targetId };
}

/**
 * CHECKS links to create and delete when a Test's list changes. One link per
 * Test and target, so a Feature stays linked while any of its requirements or
 * its description is still listed. Pass an empty prior list for a create or a
 * backfill.
 */
export function diffTestChecksEdges(
  testId: string,
  prior: readonly TestCheckedItem[],
  next: readonly TestCheckedItem[],
): TestChecksEdgeDiff {
  const priorTargets = targetIds(prior);
  const nextTargets = targetIds(next);
  return {
    creates: [...nextTargets]
      .filter((targetId) => !priorTargets.has(targetId))
      .map((targetId) => toEdge(testId, targetId)),
    deletes: [...priorTargets]
      .filter((targetId) => !nextTargets.has(targetId))
      .map((targetId) => toEdge(testId, targetId)),
  };
}

export function hasTestChecksEdgeChanges(diff: TestChecksEdgeDiff): boolean {
  return diff.creates.length > 0 || diff.deletes.length > 0;
}

export function toTestChecksEdgeDto(edge: TestChecksEdge): CreateAgentEdgeDto {
  return {
    id: edge.id,
    sourceNodeId: edge.testId,
    sourceEntityType: AgentEdgeEndpointEntityType.Task,
    targetNodeId: edge.targetId,
    targetEntityType: AgentEdgeEndpointEntityType.Task,
    type: TEST_CHECKS_EDGE_TYPE,
    category: AgentEdgeCategory.Meta,
    reasoning: TEST_CHECKS_EDGE_REASONING,
  } satisfies CreateAgentEdgeDto;
}

/**
 * The one fingerprint function. Snapshotting, approval-time comparison and the
 * pre-run check all hash the canonical content of the checked part through
 * here, so they can never disagree about whether it changed.
 */
export function fingerprintCheckedContent(canonicalContent: string): string {
  return `sha256:${createHash('sha256').update(canonicalContent, 'utf8').digest('hex')}`;
}

/** Resolves the current fingerprint of each entry, keyed by checkedItemKey. */
export type CheckedItemFingerprinter = (
  entries: readonly TestCheckedItem[],
) => Promise<Map<string, string>>;

function withSnapshot(
  entry: TestCheckedItem,
  snapshot: TestCheckedItemSnapshot,
): TestCheckedItem {
  return { ...entry, snapshot };
}

/**
 * Write each entry's snapshot into the next list. Every entry must still
 * resolve, so an approval can never keep an entry whose item or requirement
 * was removed. An entry that was already listed keeps its stored snapshot, so
 * editing a Test's steps or title never re-confirms what it checks. A new
 * entry, or a stored entry that has no snapshot yet, gets a fresh one.
 * Snapshots supplied by the author are ignored: only the server takes them.
 */
export async function stampTestCheckedItems(params: {
  prior: readonly TestCheckedItem[];
  next: readonly TestCheckedItem[];
  fingerprint: CheckedItemFingerprinter;
  takenAt: Date;
}): Promise<TestRequirementCitations> {
  const priorSnapshots = new Map(
    params.prior.flatMap((entry) =>
      entry.snapshot ? [[checkedItemKey(entry), entry.snapshot] as const] : [],
    ),
  );
  // Resolve every listed entry, including retained ones: resolving is what
  // refuses an entry whose item, requirement or part no longer exists.
  const fingerprints =
    params.next.length > 0
      ? await params.fingerprint(params.next)
      : new Map<string, string>();
  const takenAt = params.takenAt.toISOString();

  const citations = params.next.map((entry) => {
    const key = checkedItemKey(entry);
    const kept = priorSnapshots.get(key);
    if (kept) {
      return withSnapshot(entry, kept);
    }
    const fingerprint = fingerprints.get(key);
    if (!fingerprint) {
      throw new Error(`No fingerprint was produced for checked item ${key}.`);
    }
    return withSnapshot(entry, { fingerprint, takenAt });
  });
  return { citations };
}

/**
 * Fingerprint of the wording a script is written from. Assumptions count
 * because a script sets them up; the goal does not, because it changes nothing
 * a script does. A Test without assumptions keeps the fingerprint it had before
 * assumptions existed, so its script stays current.
 */
export function testWordingFingerprint(
  steps: string,
  expectedOutcome: string,
  assumptions: string,
): string {
  const wording = assumptions.trim()
    ? [steps, expectedOutcome, assumptions]
    : [steps, expectedOutcome];
  return fingerprintCheckedContent(JSON.stringify(wording));
}
