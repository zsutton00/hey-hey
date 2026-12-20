import { HttpException, HttpStatus } from '@nestjs/common';
import { SafeErrorDescription } from 'src/common/errors/safe-error-cause';

/** Why a scoped integration read could not hand back usable credentials. */
export type IntegrationUnavailableReason =
  | 'missing'
  | 'wrong_provider_type'
  | 'inactive'
  | 'github_app_required'
  | 'missing_refresh_token'
  | 'token_refresh_failed'
  | 'decryption_failed';

/** Identifiers of the underlying error that are safe to log. */
export interface IntegrationFailureCause extends SafeErrorDescription {
  /** GitHub's HTTP status and fixed error identifier, when it refused a token refresh. */
  providerStatus?: number;
  providerError?: string;
  /** The deployment setting a token refresh needed and did not find. */
  missingSetting?: string;
}

const STATUS_BY_REASON: Record<IntegrationUnavailableReason, HttpStatus> = {
  missing: HttpStatus.NOT_FOUND,
  wrong_provider_type: HttpStatus.BAD_REQUEST,
  inactive: HttpStatus.BAD_REQUEST,
  github_app_required: HttpStatus.BAD_REQUEST,
  missing_refresh_token: HttpStatus.BAD_REQUEST,
  token_refresh_failed: HttpStatus.BAD_GATEWAY,
  decryption_failed: HttpStatus.INTERNAL_SERVER_ERROR,
};

/**
 * A scoped integration read refused or failed for one fixed reason. The message is fixed text
 * and the underlying error is deliberately not retained, because a refresh failure can carry
 * the provider's response. Only its safe identifiers are kept.
 */
export class IntegrationUnavailableException extends HttpException {
  constructor(
    readonly reason: IntegrationUnavailableReason,
    readonly failureCause?: IntegrationFailureCause,
  ) {
    super(`Integration unavailable: ${reason}`, STATUS_BY_REASON[reason]);
  }
}
