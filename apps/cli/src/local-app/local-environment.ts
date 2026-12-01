import type { InstallationSecrets } from './installation-store';

/**
 * How a local Hey Hey's API, browser origin and databases are configured, whatever runs them:
 * Docker Compose for `heyhey local`, or native processes for the desktop app.
 */

/** The browser, not the API, is the WebAuthn origin: passkeys are bound to the local web app. */
export const localWebOrigin = (webPort: number) => `http://localhost:${webPort}`;
export const localWebSocketUrl = (webPort: number) => `ws://localhost:${webPort}`;
export const LOCAL_WEB_RP_ID = 'localhost';
export const LOCAL_BROWSER_TOKEN_ISSUER = 'urn:heyhey:local';
/** UI container variable the web app reads at runtime to find the bridge. */
export const LOCAL_AGENT_PORT_VARIABLE = 'VITE_LOCAL_AGENT_PORT';

/** Where the API reaches its infrastructure. Containers use service names; a host process uses published ports. */
export interface InfrastructureEndpoints {
  postgres: { host: string; port: number };
  redis: { host: string; port: number };
  graphSearchUrl: string;
}

/** The one definition of the local API's configuration, shared by the installed stack, dev mode and the desktop app. */
export function localApiEnvironment(
  secrets: InstallationSecrets,
  endpoints: InfrastructureEndpoints,
  webPort: number,
) {
  const { postgres, redis, graphSearchUrl } = endpoints;
  const webOrigin = localWebOrigin(webPort);
  const postgresAddress = `${postgres.host}:${postgres.port}`;
  const apiDatabase = `postgresql://heyhey:${secrets.api}@${postgresAddress}/heyhey`;
  return {
    HEYHEY_LOCAL_APPLICATION: 'true',
    LOCAL_INSTALLATION_SECRET: secrets.admin,
    NODE_ENV: 'production',
    DEPLOYMENT_ENVIRONMENT: 'local',
    PROJECT_DATABASE_URL: `${apiDatabase}?schema=public`,
    FLYWAY_URL: `jdbc:postgresql://${postgresAddress}/heyhey`,
    FLYWAY_USER: 'heyhey',
    FLYWAY_PASSWORD: secrets.api,
    REDIS_URL: `redis://${redis.host}:${redis.port}`,
    REDIS_HOST: redis.host,
    REDIS_PORT: String(redis.port),
    // The one graph-search process serves graph routes under /api and search routes at the root.
    GRAPH_SERVICE_URL: `${graphSearchUrl}/api`,
    EMBEDDINGS_SERVICE_URL: graphSearchUrl,
    JWT_SECRET: secrets.jwt,
    TRIGGER_SIGNING_PRIVATE_KEY: secrets.signingKey,
    SECRET_KEY: secrets.encryption,
    INTEGRATION_ENCRYPTION_KEY: secrets.encryption,
    MACHINE_ENROLLMENT_CODE_HMAC_KEY: secrets.enrollmentCodeHmac,
    // Pairing passkeys are bound to the local UI origin, not the hosted production one.
    MACHINE_ENROLLMENT_WEBAUTHN_RP_ID: LOCAL_WEB_RP_ID,
    MACHINE_ENROLLMENT_WEBAUTHN_ORIGIN: webOrigin,
    // Account sign-in passkeys use the same local UI origin.
    ACCOUNT_PASSKEY_RP_ID: LOCAL_WEB_RP_ID,
    ACCOUNT_PASSKEY_ORIGIN: webOrigin,
    // Local browser credentials carry a local-only issuer, so hosted
    // deployments reject them and this API rejects hosted credentials.
    BROWSER_TOKEN_ISSUER: LOCAL_BROWSER_TOKEN_ISSUER,
    BROWSER_TOKEN_AUDIENCE: webOrigin,
    // The api refuses to start unless these match its reviewed browser-session policy.
    BROWSER_ACCESS_TOKEN_TTL_SECONDS: '900',
    BROWSER_SESSION_INACTIVITY_TTL_SECONDS: '604800',
    BROWSER_SESSION_ABSOLUTE_TTL_SECONDS: '2592000',
    PASSWORD_CHANGE_TOKEN_TTL_SECONDS: '900',
    CORS_WHITELIST: webOrigin,
  };
}

/** Idempotent administrative provisioning; application migrations remain owned by their services. */
export function provisioningSql(apiPassword: string, graphPassword: string): string {
  return `SELECT 'CREATE ROLE heyhey LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='heyhey')\n\\gexec
ALTER ROLE heyhey PASSWORD '${apiPassword}';
SELECT 'CREATE DATABASE heyhey OWNER heyhey' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='heyhey')\n\\gexec
SELECT 'CREATE ROLE graph_search LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='graph_search')\n\\gexec
ALTER ROLE graph_search PASSWORD '${graphPassword}';
SELECT 'CREATE DATABASE heyhey_graph_search OWNER graph_search' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='heyhey_graph_search')\n\\gexec
\\connect heyhey_graph_search
CREATE EXTENSION IF NOT EXISTS vector VERSION '0.8.7';
CREATE EXTENSION IF NOT EXISTS pg_trgm;
`;
}
