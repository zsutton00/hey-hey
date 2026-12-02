import type { Installation, InstallationSecrets } from './installation-store';
import { LOCAL_WEB_CONTAINER_PORT } from './local-port';
import {
  LOCAL_AGENT_PORT_VARIABLE,
  localApiEnvironment,
  localWebSocketUrl,
  type InfrastructureEndpoints,
} from './local-environment';

export {
  LOCAL_AGENT_PORT_VARIABLE,
  LOCAL_BROWSER_TOKEN_ISSUER,
  LOCAL_WEB_RP_ID,
  localApiEnvironment,
  localWebOrigin,
  localWebSocketUrl,
  provisioningSql,
  type InfrastructureEndpoints,
} from './local-environment';

export const LOCAL_PROJECT = 'heyhey-local';
/** `heyhey local dev`'s own Compose project: its containers and volumes never hold installed data. */
export const LOCAL_DEV_PROJECT = 'heyhey-local-dev';
export const SERVICE_IMAGES = {
  api: 'api',
  ui: 'ui',
  'graph-search': 'graphSearch',
  postgres: 'postgres',
  redis: 'redis',
} as const;

const CONTAINER_ENDPOINTS: InfrastructureEndpoints = {
  postgres: { host: 'postgres', port: 5432 },
  redis: { host: 'redis', port: 6379 },
  graphSearchUrl: 'http://graph-search:8090',
};

/** Internal Compose document. Every image comes exclusively from the validated release. */
export function composeConfiguration(
  installation: Installation,
  secrets: InstallationSecrets,
  bridgePort: number,
  webPort: number,
) {
  const { release, modelDirectory } = installation;
  const image = (name: keyof typeof release.images) => release.images[name].reference;
  const labels = { 'dev.heyhey.cli-version': release.cliVersion };
  const apiEnvironment = localApiEnvironment(secrets, CONTAINER_ENDPOINTS, webPort);
  const ready = (url: string) => ({
    test: [
      'CMD',
      'node',
      '-e',
      `fetch('${url}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
    ],
    interval: '3s',
    timeout: '5s',
    retries: 40,
    start_period: '10s',
  });
  return {
    name: LOCAL_PROJECT,
    services: {
      postgres: {
        image: image('postgres'),
        labels,
        restart: 'unless-stopped',
        environment: { POSTGRES_USER: 'postgres', POSTGRES_PASSWORD: secrets.admin },
        volumes: ['postgres-data:/var/lib/postgresql/data'],
        healthcheck: {
          test: ['CMD-SHELL', 'pg_isready -U postgres'],
          interval: '3s',
          timeout: '5s',
          retries: 30,
        },
      },
      redis: {
        image: image('redis'),
        labels,
        restart: 'unless-stopped',
        command: ['redis-server', '--appendonly', 'yes'],
        volumes: ['redis-data:/data'],
        healthcheck: {
          test: ['CMD', 'redis-cli', 'ping'],
          interval: '3s',
          timeout: '5s',
          retries: 30,
        },
      },
      api: {
        image: image('api'),
        labels,
        restart: 'unless-stopped',
        environment: apiEnvironment,
        ports: ['127.0.0.1:3000:3000'],
        volumes: ['api-keys:/app/config/keys'],
        healthcheck: ready('http://127.0.0.1:3000/api/v1/auth/jwks'),
      },
      ui: {
        image: image('ui'),
        labels,
        restart: 'unless-stopped',
        ports: [`127.0.0.1:${webPort}:${LOCAL_WEB_CONTAINER_PORT}`],
        environment: {
          API_HOST: 'localhost',
          API_PORT: '3000',
          API_PROTOCOL: 'http',
          // One address for pages, API calls and live updates, so sign-in,
          // pairing and session cookies share one origin and passkey scope.
          API_PROXY_TARGET: 'http://api:3000',
          VITE_DEPLOYMENT: 'local',
          VITE_API_URL: '/api/v1',
          VITE_WS_URL: localWebSocketUrl(webPort),
          [LOCAL_AGENT_PORT_VARIABLE]: String(bridgePort),
        },
        healthcheck: ready(`http://127.0.0.1:${LOCAL_WEB_CONTAINER_PORT}/`),
      },
      'graph-search': {
        image: image('graphSearch'),
        labels,
        restart: 'unless-stopped',
        environment: {
          GRAPH_SEARCH_DATABASE_URL: `postgres://graph_search:${secrets.graph}@postgres:5432/heyhey_graph_search`,
          GRAPH_SEARCH_BIND: '0.0.0.0:8090',
          GRAPH_SEARCH_JWKS_URL: 'http://api:3000/api/v1/auth/jwks',
          GRAPH_SEARCH_GRAPH_AUDIENCE: 'graph-service',
          GRAPH_SEARCH_SEARCH_AUDIENCE: 'embeddings-service',
          REDIS_URL: 'redis://redis:6379',
          GRAPH_ENABLED: 'true',
          SEARCH_ENABLED: 'true',
          SEARCH_EMBEDDING_MODEL_DIR: '/models/snowflake-arctic-embed-s',
        },
        volumes: [
          {
            type: 'bind',
            source: modelDirectory,
            target: '/models/snowflake-arctic-embed-s',
            read_only: true,
            bind: { create_host_path: false },
          },
        ],
      },
    },
    volumes: { 'postgres-data': {}, 'redis-data': {}, 'api-keys': {} },
  };
}

/**
 * Developer-only: infrastructure ports published on loopback so an API run from source can
 * reach them. Off the usual 5432/6379 so a developer's own databases keep their ports.
 */
export const DEV_INFRASTRUCTURE_ENDPOINTS: InfrastructureEndpoints = {
  postgres: { host: '127.0.0.1', port: 55432 },
  redis: { host: '127.0.0.1', port: 56379 },
  graphSearchUrl: 'http://127.0.0.1:58090',
};

/**
 * Developer-only Compose document for `heyhey local dev`: the same pinned infrastructure as the
 * installed stack, in its own Compose project (so its own volumes), with loopback-published ports.
 * There is no UI service, and the
 * API service exists only to run Flyway against the checkout's migrations; it is never started.
 * Graph/search reaches the API on the host for its signing keys.
 */
export function devComposeConfiguration(
  installation: Installation,
  secrets: InstallationSecrets,
  bridgePort: number,
  webPort: number,
  flywayDirectory: string,
) {
  const installed = composeConfiguration(installation, secrets, bridgePort, webPort);
  const { postgres, redis, api } = installed.services;
  const graphSearch = installed.services['graph-search'];
  const dev = DEV_INFRASTRUCTURE_ENDPOINTS;
  const graphSearchPort = new URL(dev.graphSearchUrl).port;
  return {
    ...installed,
    name: LOCAL_DEV_PROJECT,
    services: {
      postgres: { ...postgres, ports: [`127.0.0.1:${dev.postgres.port}:5432`] },
      redis: { ...redis, ports: [`127.0.0.1:${dev.redis.port}:6379`] },
      api: {
        image: api.image,
        labels: api.labels,
        environment: api.environment,
        volumes: [
          { type: 'bind', source: flywayDirectory, target: '/app/db/flyway', read_only: true },
        ],
      },
      'graph-search': {
        ...graphSearch,
        environment: {
          ...graphSearch.environment,
          GRAPH_SEARCH_JWKS_URL: 'http://host.docker.internal:3000/api/v1/auth/jwks',
        },
        extra_hosts: ['host.docker.internal:host-gateway'],
        ports: [`127.0.0.1:${graphSearchPort}:8090`],
      },
    },
  };
}

/**
 * Vite dev server environment for `heyhey local dev`. The browser talks only to the dev server,
 * which proxies the API and live updates while keeping the browser's own origin, so sign-in,
 * pairing and session cookies share one origin as they do in the installed stack.
 */
export function devWebEnvironment(bridgePort: number, webPort: number): Record<string, string> {
  return {
    NODE_ENV: 'development',
    VITE_DEPLOYMENT: 'local',
    VITE_API_URL: '/api/v1',
    VITE_WS_URL: localWebSocketUrl(webPort),
    VITE_API_PROXY_TARGET: 'http://localhost:3000',
    VITE_API_PROXY_KEEP_BROWSER_ORIGIN: 'true',
    [LOCAL_AGENT_PORT_VARIABLE]: String(bridgePort),
  };
}
