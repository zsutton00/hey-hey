import {
  BadRequestException,
  Injectable,
  Logger,
  type PipeTransform,
} from '@nestjs/common';
import Ajv from 'ajv';
import type { CreateProposalAgentFixRequest } from '@hey-hey/contracts/api/models';
import { createProposalAgentFixRequestSchema } from '@hey-hey/contracts/api/custom/proposal-reconciliation.schema';

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
});
const validate = ajv.compile<CreateProposalAgentFixRequest>(
  createProposalAgentFixRequestSchema,
);

/** The body is optional: no body records a full reconciliation, an item a single-item merge. */
@Injectable()
export class ProposalAgentFixRequestPipe
  implements PipeTransform<unknown, CreateProposalAgentFixRequest>
{
  private readonly logger = new Logger(ProposalAgentFixRequestPipe.name);

  transform(value: unknown): CreateProposalAgentFixRequest {
    const body = value ?? {};
    if (!validate(body)) {
      this.logger.warn('Rejected Agent fix request body', {
        issues: validate.errors?.map(({ instancePath, keyword }) => ({
          instancePath,
          keyword,
        })),
      });
      throw new BadRequestException(
        'Agent fix request does not match the API contract.',
      );
    }
    return body;
  }
}
