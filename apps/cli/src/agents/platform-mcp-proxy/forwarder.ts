import type { OAuthClient } from '../../auth/index';
import type { ServerLogger } from '../../server/logger';
import type { McpSessionContext } from '../mcp-server-config';
import { buildMcpHeaders, resolveMcpEndpointUrl } from '../mcp-server-config';
import type { JsonRpcRequest, JsonRpcResponse, JsonValue } from './session';

export interface PlatformMcpForwarderDeps {
  oauthClient: OAuthClient;
  logger: ServerLogger;
  fetchImpl?: typeof fetch;
  endpointUrl?: string;
}

/** Why a platform MCP response could not be used. Safe to log: it never carries the body. */
export interface UnreadablePlatformResponse {
  status: number;
  method: string;
  toolName?: string;
  contentType: string | null;
  bodyLength: number;
  reason: string;
}

/** A platform MCP call whose response was not JSON-RPC. Carries the safe cause for callers. */
export class PlatformMcpResponseError extends Error {
  constructor(readonly response: UnreadablePlatformResponse) {
    super(
      `Platform MCP forwarder received an invalid JSON-RPC response (HTTP ${String(response.status)}, ${response.reason})`,
    );
    this.name = 'PlatformMcpResponseError';
  }
}

const toolNameOf = (request: JsonRpcRequest): string | undefined => {
  const name = request.method === 'tools/call' ? request.params?.['name'] : undefined;
  return typeof name === 'string' ? name : undefined;
};

const parseBody = (body: string): { value: JsonValue } | { reason: string } => {
  if (!body) {
    return { value: null };
  }
  try {
    const value: JsonValue = JSON.parse(body) as JsonValue;
    return { value };
  } catch (error) {
    return {
      reason: `body is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
};

export class PlatformMcpForwarder {
  private readonly fetchImpl: typeof fetch;
  private readonly endpointUrl: string;

  constructor(private readonly deps: PlatformMcpForwarderDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.endpointUrl = deps.endpointUrl ?? resolveMcpEndpointUrl();
  }

  async forward(request: JsonRpcRequest, context: McpSessionContext): Promise<JsonRpcResponse> {
    const tokenResult = await this.deps.oauthClient.getAccessToken();
    if (!tokenResult.success) {
      throw new Error(`Cannot forward platform MCP call: ${tokenResult.error}`);
    }

    const response = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...buildMcpHeaders(tokenResult.data, context),
      },
      body: JSON.stringify(request),
    });
    if (request.method === 'tools/list') {
      this.deps.logger.info('local.platform_mcp_proxy.catalog_response', {
        origin: new URL(this.endpointUrl).origin,
        status: response.status,
      });
    }
    const body = await response.text();
    const toolName = toolNameOf(request);
    if (!response.ok) {
      this.deps.logger.warn('local.platform_mcp_proxy.forward.http_error', {
        status: response.status,
        method: request.method,
        ...(toolName ? { toolName } : {}),
      });
    }

    const parsed = parseBody(body);
    const normalized = 'value' in parsed ? toJsonRpcResponse(parsed.value) : null;
    if (!normalized) {
      const cause: UnreadablePlatformResponse = {
        status: response.status,
        method: request.method,
        ...(toolName ? { toolName } : {}),
        contentType: response.headers.get('content-type'),
        bodyLength: body.length,
        reason: 'reason' in parsed ? parsed.reason : 'body is JSON but not a JSON-RPC response',
      };
      this.deps.logger.warn('local.platform_mcp_proxy.forward.unreadable_response', { ...cause });
      throw new PlatformMcpResponseError(cause);
    }
    return normalized;
  }
}

const isJsonObject = (value: JsonValue): value is { [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toJsonRpcResponse = (value: JsonValue): JsonRpcResponse | null => {
  if (!isJsonObject(value) || value['jsonrpc'] !== '2.0') {
    return null;
  }
  const id = value['id'];
  if (!(typeof id === 'string' || typeof id === 'number' || id === null)) {
    return null;
  }
  if ('result' in value) {
    return {
      jsonrpc: '2.0',
      id,
      result: value['result'] ?? null,
    };
  }
  const error = value['error'];
  if (error === undefined) {
    return null;
  }
  if (
    !isJsonObject(error) ||
    typeof error['code'] !== 'number' ||
    typeof error['message'] !== 'string'
  ) {
    return null;
  }
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: error['code'],
      message: error['message'],
      ...(error['data'] !== undefined ? { data: error['data'] } : {}),
    },
  };
};
