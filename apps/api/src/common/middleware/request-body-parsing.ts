import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import { imageSizeLimits } from '../../services/tasks/image-size-limits';

interface PayloadTooLargeError extends Error {
  type: 'entity.too.large';
  limit: number;
  length?: number;
}

const isPayloadTooLarge = (error: unknown): error is PayloadTooLargeError =>
  error instanceof Error &&
  'type' in error &&
  error.type === 'entity.too.large';

const logger = new Logger('RequestBody');

function rejectOversizedBody(
  error: unknown,
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (!isPayloadTooLarge(error)) {
    next(error);
    return;
  }

  logger.warn({
    event: 'request_body_too_large',
    code: error.type,
    limitBytes: error.limit,
    lengthBytes: error.length,
    method: request.method,
    path: request.path,
  });
  response.status(413).json({
    success: false,
    message: `Request body is too large. The limit is ${error.limit / (1024 * 1024)} MB.`,
    statusCode: 413,
    timestamp: new Date().toISOString(),
    path: request.path,
  });
}

const isMcpJson = (request: IncomingMessage): boolean =>
  request.url?.split('?')[0] === '/mcp' &&
  (request.headers['content-type']?.includes('application/json') ?? false);

/** Expects an application created with `bodyParser: false`. */
export function useRequestBodyParsing(app: NestExpressApplication): void {
  const { jsonBodyLimit, mcpJsonBodyLimit } = imageSizeLimits();

  // First, so it parses MCP calls before the general limit applies to them.
  app.useBodyParser('json', { limit: mcpJsonBodyLimit, type: isMcpJson });
  app.useBodyParser('json', { limit: jsonBodyLimit });

  // Parse URL-encoded bodies (OAuth form submissions)
  app.useBodyParser('urlencoded', { extended: true });

  app.use(rejectOversizedBody);
}
