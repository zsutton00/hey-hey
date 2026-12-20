import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { GitHubWebhookAcceptedResponseDto } from '@hey-hey/contracts/api/models';
import { Public } from '../auth/decorators/public.decorator';
import { describeSafeError } from '../common/errors/safe-error-cause';
import { GitHubAppWebhookService } from '../services/integrations/github-app-webhook.service';
import {
  GitHubOAuthSettingMissingError,
  requireGitHubSetting,
} from '../services/integrations/github-oauth.service';
import { GitHubWebhookPayload } from '../types/webhook.types';

const SIGNATURE = /^sha256=[0-9a-fA-F]{64}$/;

/** A request GitHub sent wrongly, or that someone other than GitHub sent. */
class RejectedDelivery extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  constructor(private readonly gitHubApp: GitHubAppWebhookService) {}

  /** The one webhook endpoint of the environment's GitHub App. */
  @Public()
  @Post('github')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept a GitHub App webhook delivery',
    description:
      'Verifies the delivery with the GitHub App webhook secret and hands it off to every project bound to its repository.',
  })
  @ApiHeader({ name: 'x-github-event', required: true })
  @ApiHeader({ name: 'x-github-delivery', required: true })
  @ApiHeader({ name: 'x-hub-signature-256', required: true })
  @ApiResponse({ status: HttpStatus.OK, type: Object })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST })
  async handleGitHubWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Body() payload: GitHubWebhookPayload,
    @Headers('x-github-event') eventName?: string,
    @Headers('x-hub-signature-256') signature?: string,
    @Headers('x-github-delivery') deliveryId?: string,
  ): Promise<GitHubWebhookAcceptedResponseDto> {
    try {
      const rawBody = this.verifiedBody(request, signature);
      const outcome = await this.gitHubApp.accept({
        payload,
        rawBody,
        eventName: requireHeader(eventName, 'x-github-event'),
        deliveryId: requireHeader(deliveryId, 'x-github-delivery'),
      });

      this.logger.debug('GitHub webhook delivery acknowledged', {
        eventName,
        deliveryId,
        ...outcome,
      });
      return { accepted: true } satisfies GitHubWebhookAcceptedResponseDto;
    } catch (error) {
      throw this.failure(error, { eventName, deliveryId });
    }
  }

  /** Nothing in the body is trusted until the App secret verifies these exact bytes. */
  private verifiedBody(
    request: RawBodyRequest<Request>,
    signature: string | undefined,
  ): Buffer {
    const provided = requireHeader(signature, 'x-hub-signature-256');
    if (!SIGNATURE.test(provided)) {
      throw new RejectedDelivery('invalid_signature_format');
    }
    const rawBody = request.rawBody;
    if (!rawBody || rawBody.length === 0) {
      throw new RejectedDelivery('missing_raw_body');
    }

    const secret = requireGitHubSetting('GITHUB_APP_WEBHOOK_SECRET');
    const expected = Buffer.from(
      `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`,
    );
    const actual = Buffer.from(provided.toLowerCase());
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw new RejectedDelivery('signature_mismatch');
    }

    return rawBody;
  }

  private failure(
    error: unknown,
    context: { eventName?: string; deliveryId?: string },
  ): Error {
    if (error instanceof RejectedDelivery) {
      this.logger.warn('GitHub webhook delivery rejected', {
        ...context,
        reason: error.reason,
      });
      return new BadRequestException('Invalid request');
    }
    if (error instanceof BadRequestException) {
      this.logger.warn('GitHub webhook delivery rejected', {
        ...context,
        reason: 'invalid_payload',
        ...describeSafeError(error),
      });
      return new BadRequestException('Invalid request');
    }

    this.logger.error('GitHub webhook delivery could not be handed off', {
      ...context,
      ...describeSafeError(error),
      ...(error instanceof GitHubOAuthSettingMissingError
        ? { missingSetting: error.setting }
        : {}),
    });
    return new InternalServerErrorException('Webhook processing failed');
  }
}

function requireHeader(value: string | undefined, name: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new RejectedDelivery(`missing_${name}`);
  }
  return value;
}
