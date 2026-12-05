import { HttpException, HttpStatus } from '@nestjs/common';
import { ExternalRecordRetrievalErrorDto } from '@hey-hey/contracts/api/models';

/**
 * The single display-safe 502 for any provider-read failure on an External Record.
 * Its body is the generated error contract and is sent to the client verbatim.
 */
export class ExternalRecordRetrievalException extends HttpException {
  constructor(
    externalRecordId: ExternalRecordRetrievalErrorDto['externalRecordId'],
  ) {
    const body = {
      externalRecordId,
      message:
        ExternalRecordRetrievalErrorDto.MessageEnum
          .WeEncounteredAnErrorRetrievingTheDataForThisExternalRecord,
    } satisfies ExternalRecordRetrievalErrorDto;

    super(body, HttpStatus.BAD_GATEWAY);
  }
}
