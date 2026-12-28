import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { LocalRunMediaErrorCode, type LocalRunMediaErrorResponse } from '@hey-hey/contracts/local';
import type { KeyPairStore } from '../../credentials';
import { NOOP_LOGGER, type ServerLogger } from '../logger';
import { isAttachmentRunId, type RunAttachmentStore } from '../run-attachment-store';
import { readRunMediaType } from '../run-media';
import { admitMachine, createCorsMiddleware } from './local-run-admission';

const operation = 'run.media.read';
const route = '/:runId/media/:mediaId';

const failureCode = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : 'UNKNOWN';

/** Streams one image or video a Run keeps, found by its id and never by a path. */
export const createRunMediaRouter = (dependencies: {
  allowedOrigins: readonly string[];
  keyPairStore: Pick<KeyPairStore, 'loadCurrentMachineId'>;
  attachmentStore: RunAttachmentStore;
  logger?: ServerLogger;
}): Router => {
  const router = Router();
  const logger = dependencies.logger ?? NOOP_LOGGER;

  router.all(route, createCorsMiddleware(dependencies.allowedOrigins, logger, operation));
  router.get(route, async (request, response) => {
    const requestId = randomUUID();
    const { runId, mediaId } = request.params;
    const machineId = request.query['machineId'];
    const fail = (
      status: number,
      code: LocalRunMediaErrorCode,
      message: string,
      reason: string,
    ): void => {
      logger.warn('local.run_media.rejected', { requestId, runId, mediaId, code, reason });
      response.status(status).json({
        requestId,
        operation,
        status: 'error',
        error: { code, message },
      } satisfies LocalRunMediaErrorResponse);
    };
    const notFound = (reason: string): void =>
      fail(404, LocalRunMediaErrorCode.MediaNotFound, 'The file is no longer available.', reason);

    // A page can embed media without sending Origin, which would pass the check for other routes.
    if (!request.get('origin')) {
      fail(
        403,
        LocalRunMediaErrorCode.InvalidRequest,
        'Local Run media can only be read from an approved browser origin.',
        'origin_missing',
      );
      return;
    }
    if (
      !isAttachmentRunId(runId) ||
      !isAttachmentRunId(mediaId) ||
      typeof machineId !== 'string' ||
      !machineId.trim()
    ) {
      fail(
        400,
        LocalRunMediaErrorCode.InvalidRequest,
        'A Run ID, media ID and machine ID are required.',
        'invalid_request',
      );
      return;
    }
    const admission = await admitMachine(dependencies.keyPairStore, machineId, () =>
      logger.warn('local.run_media.machine_identity.failed', { requestId, runId }),
    );
    if (!admission.admitted) {
      fail(
        admission.status,
        LocalRunMediaErrorCode.MachineNotBound,
        admission.message,
        admission.reason,
      );
      return;
    }

    try {
      // Retention deletes these files with their Run, so a stored file is proof the Run is here.
      const filePath = await dependencies.attachmentStore.findById(runId, mediaId);
      if (!filePath) {
        notFound('not_stored');
        return;
      }
      const mediaType = await readRunMediaType(filePath);
      if (!mediaType) {
        notFound('not_media');
        return;
      }

      response.setHeader('Content-Type', mediaType);
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Cache-Control', 'private, no-cache');
      // Streams from disk and answers byte ranges, so a video can seek without being loaded whole.
      response.sendFile(
        path.basename(filePath),
        { root: path.dirname(filePath), dotfiles: 'allow', cacheControl: false },
        (error?: Error) => {
          if (!error) {
            logger.debug('local.run_media.served', { requestId, runId, mediaId });
            return;
          }
          const code = failureCode(error);
          if (response.headersSent || code === 'ECONNABORTED') {
            // Browsers drop a video request whenever the person seeks or leaves.
            logger.debug('local.run_media.interrupted', { requestId, runId, mediaId, code });
            return;
          }
          if ('status' in error && error.status === 416) {
            response.status(416).end();
            return;
          }
          if ('status' in error && error.status === 404) {
            notFound('deleted_while_reading');
            return;
          }
          fail(500, LocalRunMediaErrorCode.ReadFailed, 'The file could not be read.', code);
        },
      );
    } catch (error) {
      fail(
        500,
        LocalRunMediaErrorCode.ReadFailed,
        'The file could not be read.',
        failureCode(error),
      );
    }
  });

  return router;
};
