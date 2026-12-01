import type { AgentProviderId } from './providers/provider-config';

/**
 * Claude Code saves an MCP text result above 50,000 characters to a file
 * unless the tool's `tools/list` entry declares a larger allowance, up to
 * this ceiling. Project Assistant has no file-reading tools, so its Hey Hey
 * tools declare the ceiling to receive large results inline.
 * https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings
 */
export const CLAUDE_MAX_INLINE_RESULT_CHARS = 500_000;

/**
 * Codex cuts the middle out of a tool result above about 10,000 tokens unless
 * the server's config gives that tool a larger `output_token_limit`. This is
 * Claude's ceiling at four characters per token.
 */
export const CODEX_LARGE_RESULT_TOKEN_LIMIT = CLAUDE_MAX_INLINE_RESULT_CHARS / 4;

const MAX_RESULT_SIZE_META_KEY = 'anthropic/maxResultSizeChars';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only Project Assistant sessions on Claude declare the inline allowance. */
export const declaresInlineResultAllowance = (input: {
  provider: AgentProviderId;
  handlerId: string;
}): boolean => input.provider === 'claude' && input.handlerId === 'project_assistant';

/** Only Project Assistant sessions on Codex raise the per-tool output limit. */
export const raisesCodexToolOutputLimit = (input: {
  provider: AgentProviderId;
  handlerId: string;
}): boolean => input.provider === 'codex' && input.handlerId === 'project_assistant';

/** Adds the allowance to one final `tools/list` entry, keeping any existing `_meta`. */
export const withInlineResultAllowance = <T extends object>(
  entry: T,
): T & { _meta: Record<string, unknown> } => {
  const existing = '_meta' in entry ? entry._meta : undefined;
  const meta = isRecord(existing) ? existing : {};
  return {
    ...entry,
    _meta: { ...meta, [MAX_RESULT_SIZE_META_KEY]: CLAUDE_MAX_INLINE_RESULT_CHARS },
  };
};
