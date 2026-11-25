import { z } from 'zod';

// The API wraps every success in the standard ApiResponse envelope; only `data` is ours to validate.
const localBootstrapResponseSchema = z.object({
  data: z.strictObject({
    handoffToken: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/),
    expiresInSeconds: z.literal(120),
    accountHasPasskey: z.boolean(),
  }),
});

interface LocalHandoff {
  handoffToken: string;
  /** The local account already has a live passkey, so this is not a first-time setup. */
  accountHasPasskey: boolean;
}

export async function createLocalHandoff(
  apiOrigin: string,
  installationSecret: string,
): Promise<LocalHandoff> {
  const endpoint = new URL('/api/v1/auth/local/bootstrap', apiOrigin);
  const response = await fetch(endpoint.toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { 'X-HeyHey-Local-Secret': installationSecret },
  });
  if (!response.ok) {
    throw Object.assign(
      new Error(`Local account access could not be prepared (HTTP ${response.status}).`),
      { status: response.status },
    );
  }
  const payload = localBootstrapResponseSchema.parse(JSON.parse(await response.text()));
  return payload.data;
}
