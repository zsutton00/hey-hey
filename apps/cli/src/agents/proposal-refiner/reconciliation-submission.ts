import type { PromptTypeHandlerDeps } from '../prompt-type-handler';
import type {
  PassThroughSubmissionToolDeclaration,
  SubmissionToolExecuteContext,
} from '../submission-tools/types';
import type { ProposalReconciliationState } from '@hey-hey/contracts/api/models';
import { proposalReconciliationCandidateSchema } from '@hey-hey/contracts/api/custom/proposal-reconciliation.schema';
import { parseCandidate, parseReconciliationResponse } from './reconciliation-boundary';
import { formatReconciliationContext } from './reconciliation-context';

// MCP clients reject a tools/list whose tool schema has no root `type: "object"`, which
// drops every submission tool on the server. The refiner only submits AGENT_FIX; MERGE and
// suggestion decisions are user actions. The agent supplies only the method and result: the
// tool attaches the server-issued bases and revisions it prepared, so the agent never copies
// current content back. Full-contract validation of the built request stays in `parseCandidate`.
function agentFixInputSchemaFrom() {
  const schema = proposalReconciliationCandidateSchema.oneOf.find((branch) =>
    branch.properties.method.enum.some((method) => method === 'AGENT_FIX'),
  );
  if (!schema || !('proposedResult' in schema.properties)) {
    throw new Error('Reconciliation contract has no AGENT_FIX candidate schema.');
  }

  return {
    type: 'object',
    additionalProperties: false,
    required: ['method', 'proposedResult'],
    properties: {
      method: schema.properties.method,
      proposedResult: schema.properties.proposedResult,
    },
  };
}

interface ReconciliationScope {
  proposalId: string;
  organizationId: string;
  projectId: string;
  deps: PromptTypeHandlerDeps;
  state: ProposalReconciliationState;
}

export class ProposalReconciliationSubmission implements PassThroughSubmissionToolDeclaration {
  readonly kind = 'pass_through' as const;
  readonly name = 'submit_proposal_reconciliation';
  readonly description =
    'Submit a complete reconciled proposal for user review. Scoped to this refiner proposal; never approves or applies.';
  readonly inputSchema = agentFixInputSchemaFrom();
  private readonly scopes = new Map<string, ReconciliationScope>();

  private endpoint(
    scope: Pick<ReconciliationScope, 'deps' | 'organizationId' | 'projectId' | 'proposalId'>,
  ): string {
    return `${scope.deps.apiBaseUrl.replace(/\/$/u, '')}/organizations/${encodeURIComponent(scope.organizationId)}/projects/${encodeURIComponent(scope.projectId)}/proposals/${encodeURIComponent(scope.proposalId)}/reconciliation`;
  }

  async prepare(
    runId: string,
    scope: Omit<ReconciliationScope, 'state'>,
  ): Promise<ProposalReconciliationState> {
    const token = await scope.deps.auth.getAccessToken();
    const response = await scope.deps.fetchImpl(this.endpoint(scope), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Cannot load reconciliation content (${response.status}).`);
    const state = parseReconciliationResponse(await response.json());
    this.scopes.set(runId, { ...scope, state });
    scope.deps.logger.info('proposal_refiner.reconciliation.loaded', {
      runId,
      proposalId: scope.proposalId,
      status: state.status,
    });
    return state;
  }

  async execute(context: SubmissionToolExecuteContext) {
    const scope = this.scopes.get(context.runId);
    if (!scope) throw new Error('Reconciliation context has not been prepared for this run.');
    const candidate = parseCandidate({
      method: 'AGENT_FIX',
      proposedResult: context.args['proposedResult'],
      expectedCurrentBases: scope.state.currentBases,
      expectedFutureRevision: scope.state.futureRevision,
      expectedCandidateRevisionId: scope.state.candidateRevisionId,
    });
    const token = await scope.deps.auth.getAccessToken();
    const response = await scope.deps.fetchImpl(this.endpoint(scope), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Agent-Session-ID': context.runId,
      },
      body: JSON.stringify(candidate),
    });
    scope.deps.logger.info('proposal_refiner.reconciliation.submitted', {
      runId: context.runId,
      proposalId: scope.proposalId,
      status: response.status,
    });
    if (response.status === 409) {
      const current = await this.prepare(context.runId, scope);
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Content changed. Review this refreshed context and prepare a new candidate; unresolved semantic choices require the user.\n\n${formatReconciliationContext(current)}`,
          },
        ],
      };
    }
    if (!response.ok) throw new Error(`Candidate was not accepted (${response.status}).`);
    const state = parseReconciliationResponse(await response.json());
    if (state.replacementProposalId)
      context.run?.activeTurn?.includeExistingProposals([state.replacementProposalId]);
    return { content: [{ type: 'text', text: formatReconciliationContext(state) }] };
  }
}
