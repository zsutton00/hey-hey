import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ExternalAgentNodeBase,
  QuestionsNodeBase,
  isWaitingNode,
  validateExternalAgentCompletion,
  validateQuestionsAction,
  type INode,
} from 'src/types/flow-internal.types';
import * as TestUtils from 'src/utils/testUtils';
import { PLAN_SHAPING_NODES } from '../../constants/node-ids';
import {
  answerReport,
  decisionReport,
} from '../plan-shaping/__tests__/decision-report.fixture';

const NODE_SOURCE_ROOTS = [
  path.resolve(__dirname, '..'),
  path.resolve(__dirname, '../../../services/workflows'),
];

const isNodeSource = (file: string): boolean =>
  /\.nodes?\.ts$/.test(file) &&
  !file.includes(`${path.sep}__tests__${path.sep}`);

const listSources = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return isNodeSource(full) ? [full] : [];
  });

type NodeClass = new (...args: never[]) => INode;

const isWaitingNodeClass = (value: unknown): value is NodeClass =>
  typeof value === 'function' &&
  (value.prototype instanceof QuestionsNodeBase ||
    value.prototype instanceof ExternalAgentNodeBase);

/** Every concrete step class that parks on the user, as shipped. */
const waitingSteps = (): INode[] =>
  NODE_SOURCE_ROOTS.flatMap(listSources)
    .flatMap((file) => Object.values(require(file) as Record<string, unknown>))
    .filter(isWaitingNodeClass)
    .map((NodeClass) => Reflect.construct(NodeClass, []) as INode)
    // An abstract intermediate class declares no connector of its own.
    .filter((node) => isWaitingNode(node) && node.decisionAnswer !== undefined);

/** Realistic answers: changes, all "no change" with notes, and shared labels. */
const answers = [
  answerReport(
    decisionReport,
    {
      'schedule-scope': 'align-weekly',
      'export-access': 'admins',
      'retention-wording': 'keep',
    },
    'Admins only, please.',
  ),
  answerReport(
    decisionReport,
    {
      'schedule-scope': 'keep',
      'export-access': 'keep',
      'retention-wording': 'keep',
    },
    'Nothing for now.',
  ),
  answerReport(
    decisionReport,
    {
      'schedule-scope': 'keep',
      'export-access': 'members',
      'retention-wording': 'keep',
    },
    '',
  ),
];

describe('every waiting workflow step declares how it takes a decision report answer', () => {
  const steps = waitingSteps();

  it('finds the shipped waiting steps, including plan generation review', () => {
    expect(steps.map((step) => step.id)).toEqual(
      expect.arrayContaining([
        PLAN_SHAPING_NODES.FEATURE_SYNC_REVIEW,
        PLAN_SHAPING_NODES.FEATURE_SYNC_ITERATE,
      ]),
    );
  });

  it.each(steps.map((step) => [step.id, step] as const))(
    '%s: each translated answer is one the step itself accepts',
    (_id, step) => {
      if (!isWaitingNode(step)) throw new Error('not a waiting step');
      const connector = step.decisionAnswer;
      expect(['notAnswerable', 'translate']).toContain(connector.kind);
      if (connector.kind !== 'translate') return;

      for (const answer of answers) {
        const message = TestUtils.createMockFlowUserMessage({
          data: connector.translate(answer),
        });
        if (step instanceof ExternalAgentNodeBase) {
          expect(() =>
            validateExternalAgentCompletion({
              nodeId: step.id,
              actions: step.actions,
              message,
            }),
          ).not.toThrow();
          continue;
        }

        const { actions } = step;
        if (!actions) {
          throw new Error(
            `${step.id} translates report answers but declares no actions`,
          );
        }
        expect(() =>
          validateQuestionsAction({ nodeId: step.id, actions, message }),
        ).not.toThrow();
      }
    },
  );
});
