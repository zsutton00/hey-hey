import { chmod, mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { StructuredServerLogger } from '../server/logger';
import { releaseManifestSchema, type ReleaseManifest } from '../release/release-manifest';

const secretSchema = z.strictObject({
  admin: z.string().regex(/^[a-f0-9]{64}$/),
  api: z.string().regex(/^[a-f0-9]{64}$/),
  graph: z.string().regex(/^[a-f0-9]{64}$/),
  jwt: z.string().regex(/^[a-f0-9]{64}$/),
  encryption: z.string().regex(/^[a-f0-9]{64}$/),
  enrollmentCodeHmac: z.string().regex(/^[a-f0-9]{64}$/),
  signingKey: z.string().min(1),
});
export type InstallationSecrets = z.infer<typeof secretSchema>;

export interface InstallationRecord<Release> {
  release: Release;
  modelDirectory: string;
}
export type Installation = InstallationRecord<ReleaseManifest>;
const updateConsentSchema = z.strictObject({
  from: releaseManifestSchema,
  target: releaseManifestSchema,
});

/**
 * One local installation's identity and secrets, whatever runs it. `heyhey local` records its
 * release manifest; the desktop app records its bundle release.
 */
export class InstallationIdentity<Release> {
  protected readonly logger = new StructuredServerLogger({}, { component: 'local-installation' });
  private readonly installationSchema: z.ZodType<InstallationRecord<Release>>;

  constructor(
    readonly directory: string,
    releaseSchema: z.ZodType<Release>,
  ) {
    this.installationSchema = z.strictObject({
      release: releaseSchema,
      modelDirectory: z.string().min(1),
    });
  }

  /** Where the downloaded embedding model is kept. Not configurable. */
  get modelDirectory(): string {
    return join(this.directory, 'models', 'snowflake-arctic-embed-s');
  }

  async read(): Promise<InstallationRecord<Release> | undefined> {
    try {
      return this.installationSchema.parse(
        JSON.parse(await readFile(join(this.directory, 'installation.json'), 'utf8')),
      );
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw new Error(
        'Local installation identity is unreadable. Restore installation.json from backup before retrying; do not remove data.',
        { cause: error },
      );
    }
  }

  async prepare(release: Release): Promise<InstallationRecord<Release>> {
    const existing = await this.read();
    if (existing) {
      await this.secrets();
      return existing;
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700);
    await this.createSecrets();
    const installation = { release, modelDirectory: this.modelDirectory };
    try {
      await writeFile(join(this.directory, 'installation.json'), JSON.stringify(installation), {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error;
      }
    }
    const persisted = await this.read();
    if (!persisted) {
      throw new Error(
        'Installation identity disappeared. Restore installation.json before retrying.',
      );
    }
    return persisted;
  }

  /** Records the release that now owns this installation's data. */
  async recordRelease(
    installation: InstallationRecord<Release>,
    release: Release,
  ): Promise<InstallationRecord<Release>> {
    const next = { ...installation, release };
    await this.atomicWrite('installation.json', next);
    return next;
  }

  private async createSecrets(): Promise<void> {
    const key = generateKeyPairSync('ed25519')
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const secret = () => randomBytes(32).toString('hex');
    const values: InstallationSecrets = {
      admin: secret(),
      api: secret(),
      graph: secret(),
      jwt: secret(),
      encryption: secret(),
      enrollmentCodeHmac: secret(),
      signingKey: Buffer.from(key).toString('base64'),
    };
    try {
      await writeFile(join(this.directory, 'secrets.json'), JSON.stringify(values), {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error;
      }
    }
    await this.secrets();
  }

  async secrets(): Promise<InstallationSecrets> {
    try {
      const path = join(this.directory, 'secrets.json');
      await chmod(path, 0o600);
      return secretSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    } catch (error) {
      this.logger.error('local.installation.secrets_unreadable', { error });
      throw new Error(
        'Restore protected local secrets.json from backup before retrying. Existing secrets will never be replaced.',
        { cause: error },
      );
    }
  }

  protected async atomicWrite(name: string, value: unknown): Promise<void> {
    const temporary = join(this.directory, `${name}.${process.pid}.tmp`);
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, join(this.directory, name));
  }
}

/** `heyhey local`'s installation: its release manifest, Compose documents and update consent. */
export class InstallationStore extends InstallationIdentity<ReleaseManifest> {
  constructor(directory: string) {
    super(directory, releaseManifestSchema);
  }

  get composePath(): string {
    return join(this.directory, 'compose.json');
  }

  /** Developer-only infrastructure document for `heyhey local dev`; same project and volumes. */
  get devComposePath(): string {
    return join(this.directory, 'compose.dev.json');
  }

  async recordUpdate(from: ReleaseManifest, target: ReleaseManifest): Promise<void> {
    await this.atomicWrite('update-consent.json', { from, target });
  }

  async updateConsent(): Promise<z.infer<typeof updateConsentSchema> | undefined> {
    try {
      return updateConsentSchema.parse(
        JSON.parse(await readFile(join(this.directory, 'update-consent.json'), 'utf8')),
      );
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  async adoptRelease(installation: Installation, release: ReleaseManifest): Promise<Installation> {
    const next = await this.recordRelease(installation, release);
    await unlink(join(this.directory, 'update-consent.json'));
    return next;
  }

  async writeCompose(config: unknown, path: string = this.composePath): Promise<void> {
    await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
    await chmod(path, 0o600);
  }
}

/** The desktop app's installation: it records the bundle release, or null for a staging runtime. */
export class BundleInstallation extends InstallationIdentity<string | null> {
  constructor(directory: string) {
    super(directory, z.string().min(1).nullable());
  }
}
