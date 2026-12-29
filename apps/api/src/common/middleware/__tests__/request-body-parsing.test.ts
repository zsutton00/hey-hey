import { Body, Controller, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { validateImageSectionContent } from '../../../services/tasks/image-section-content.validator';
import { useRequestBodyParsing } from '../request-body-parsing';

@Controller('mcp')
class McpEchoController {
  @Post()
  count(@Body() body: { images: unknown[] }) {
    return { count: body.images.length };
  }
}

@Controller('proposals')
class ProposalEchoController {
  @Post()
  validate(@Body() body: { updates: { sections: [{ content: unknown }] } }) {
    return validateImageSectionContent(body.updates.sections[0].content);
  }
}

const png = (bytes: number) => {
  const image = Buffer.alloc(bytes, 0x01);
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { mimeType: 'image/png', data: image.toString('base64') };
};

const proposal = (content: unknown) => ({
  updates: { sections: [{ key: 'screenshot', content }] },
});

describe('image size on local and hosted installs', () => {
  const environment = { ...process.env };
  let app: NestExpressApplication;

  async function start(local: boolean) {
    process.env.DEPLOYMENT_ENVIRONMENT = local ? 'local' : 'test';
    process.env.HEYHEY_LOCAL_APPLICATION = String(local);
    const module = await Test.createTestingModule({
      controllers: [ProposalEchoController, McpEchoController],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      rawBody: true,
    });
    useRequestBodyParsing(app);
    await app.init();
  }

  afterEach(async () => {
    await app.close();
    process.env = { ...environment };
  });

  it.each([5_000_000, 50_000_000])(
    'keeps a %i byte image in a proposal unchanged on a local install',
    async (bytes) => {
      await start(true);
      const content = png(bytes);

      const response = await request(app.getHttpServer())
        .post('/proposals')
        .send(proposal(content))
        .expect(201);

      expect(response.body.success).toBe(true);
      // Compared as booleans so a failure never prints megabytes of base64.
      expect(response.body.canonicalContent === JSON.stringify(content)).toBe(
        true,
      );
    },
  );

  it('rejects an image over the local ceiling', async () => {
    await start(true);

    const response = await request(app.getHttpServer())
      .post('/proposals')
      .send(proposal(png(50_000_001)))
      .expect(201);

    expect(response.body).toEqual({
      success: false,
      message: 'data: image exceeds 50000000 bytes',
    });
  });

  it.each([
    [true, 106_000_000, '100 MB'],
    [false, 3_000_000, '2 MB'],
  ])(
    'answers 413 with the limit for an oversized request (local: %s)',
    async (local, bytes, limit) => {
      await start(local);

      const response = await request(app.getHttpServer())
        .post('/proposals')
        .set('Content-Type', 'application/json')
        .send(`{"padding":"${'a'.repeat(bytes)}"}`)
        .expect(413);

      expect(response.body.message).toBe(
        `Request body is too large. The limit is ${limit}.`,
      );
    },
  );

  it('accepts two near-limit images in one hosted MCP call', async () => {
    await start(false);
    const images = [png(1_000_000), png(1_000_000)];

    const response = await request(app.getHttpServer())
      .post('/mcp')
      .send({ images })
      .expect(201);

    expect(response.body.count).toBe(2);
  });

  it('keeps the 1,000,000 byte image limit on hosted', async () => {
    await start(false);

    const response = await request(app.getHttpServer())
      .post('/proposals')
      .send(proposal(png(1_000_001)))
      .expect(201);

    expect(response.body.message).toBe('data: image exceeds 1000000 bytes');
  });
});
