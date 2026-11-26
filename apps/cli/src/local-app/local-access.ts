import { z } from 'zod';
import { buildInjectedCredential } from '../auth/index';
import type { LocalApprovalSecret } from '../auth/local-approval';
import type { LocalCodingAgentDetectionDto } from '../shared/api';
import type { LocalCliState } from './local-cli-state';

const localCliCredentialsResponseSchema = z.object({
  data: z.strictObject({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresInSeconds: z.number().int().positive(),
  }),
});

interface LocalPairingHandoff {
  userCode: string;
  /** Present only for a genuine first passkey; any later pairing is confirmed at the terminal. */
  localApproval?: LocalApprovalSecret;
  agents: LocalCodingAgentDetectionDto;
}

/** Secrets ride only in the fragment, which browsers never send to a server. */
export const localWebUrl = (
  webOrigin: string,
  handoffToken?: string,
  pairing?: LocalPairingHandoff,
): string => {
  const url = new URL('/local', webOrigin);
  const fragment = new URLSearchParams();
  if (pairing) {
    url.searchParams.set('pairing', 'started');
    fragment.set('code', pairing.userCode);
    if (pairing.localApproval) {
      fragment.set('approval', pairing.localApproval.fragmentValue);
    }
    fragment.set('agents', JSON.stringify(pairing.agents));
  }
  if (handoffToken) {
    fragment.set('handoff', handoffToken);
  }
  url.hash = fragment.toString();
  return url.toString();
};

/** The local application has no login: the installation secret is the CLI's proof of authority. */
export async function storeLocalCliCredentials(
  installationSecret: string,
  state: LocalCliState,
  apiOrigin = 'http://localhost:3000',
): Promise<void> {
  const response = await fetch(new URL('/api/v1/auth/local/cli-credentials', apiOrigin), {
    signal: AbortSignal.timeout(10_000),
    method: 'POST',
    headers: { 'X-HeyHey-Local-Secret': installationSecret },
  });
  if (!response.ok) {
    throw Object.assign(
      new Error(`Local CLI access could not be prepared (HTTP ${response.status}).`),
      { status: response.status },
    );
  }
  const { data } = localCliCredentialsResponseSchema.parse(JSON.parse(await response.text()));
  const credential = buildInjectedCredential({
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
  });
  await state.credentials.store('heyhey:oauth:local-application', credential);
}
