import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import {
  GitHubAppSetupService,
  GitHubCallbackQuery,
} from '../services/integrations/github-app-setup.service';

/** The one GitHub App authorization return, shared by every project in this deployment. */
@Controller('api/v1/integrations/github')
export class GitHubAppCallbackController {
  constructor(private readonly setup: GitHubAppSetupService) {}

  @Public()
  @Get('callback')
  async callback(
    @Query() query: GitHubCallbackQuery,
    @Res() response: Response,
  ): Promise<void> {
    response.redirect(await this.setup.handleCallback(query));
  }
}
