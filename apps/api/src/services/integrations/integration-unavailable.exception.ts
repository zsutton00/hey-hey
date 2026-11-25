import { HttpException, HttpStatus } from '@nestjs/common';

/** Why a scoped integration read could not hand back usable credentials. */
export type IntegrationUnavailableReason =
  | 'missing'
  | 'wrong_provider_type'
  | 'inactive'
  | 'missing_refresh_token'
  | 'token_refresh_failed';

const STATUS_BY_REASON: Record<IntegrationUnavailableReason, HttpStatus> = {
  missing: HttpStatus.NOT_FOUND,
  wrong_provider_type: HttpStatus.BAD_REQUEST,
  inactive: HttpStatus.BAD_REQUEST,
  missing_refresh_token: HttpStatus.BAD_REQUEST,
  token_refresh_failed: HttpStatus.BAD_GATEWAY,
};

/**
 * A scoped integration read refused or failed for one fixed reason. The message is fixed text
 * and the underlying error is deliberately not retained, because a refresh failure can carry
 * the provider's response.
 */
export class IntegrationUnavailableException extends HttpException {
  constructor(readonly reason: IntegrationUnavailableReason) {
    super(`Integration unavailable: ${reason}`, STATUS_BY_REASON[reason]);
  }
}
