import { HttpException } from '@nestjs/common';
import type {
  UserSettingsRevisionConflictResponse,
  UserSettingsValidationErrorResponse,
} from '@hey-hey/contracts/api/models';

/**
 * A rejected settings save. The exception filter sends the body as declared,
 * because the standard envelope drops the issues and revisions.
 */
export class PersonalSettingsException extends HttpException {
  constructor(
    body:
      | UserSettingsValidationErrorResponse
      | UserSettingsRevisionConflictResponse,
  ) {
    super(body, body.statusCode);
  }
}
