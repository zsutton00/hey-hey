#!/usr/bin/env node
// Measures what one agent session was sent and what it did, from local Claude Code
// transcripts and Codex rollouts. It counts; the skill that runs it does the judging.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const CLAUDE_ROOT = join(homedir(), '.claude', 'projects');
const CODEX_ROOT = join(homedir(), '.codex', 'sessions');

const MIN_LINE = 40;
const CHARS_PER_TOKEN = 3.5;
const MIN_INJECTED_REPEAT = 300;
const MIN_RESULT_REPEAT = 600;
const MIN_LISTED_SECTION = 300;
const LINE_NUMBER = /^\s*\d+\t/;
// Leading `cd`, `source`, `set`, `export` and `VAR=value` hide which program a command ran.
const SHELL_PREAMBLE = /^(?:(?:cd|source|set|export)\b[^&;\n]*(?:&&|;|\n)\s*|[A-Za-z_]+=\S+\s+)+/;

const USAGE = `Usage:
  analyze-session.mjs list [--match <text>] [--limit <n>]
  analyze-session.mjs report <session id | transcript path> [--out <dir>]
  analyze-session.mjs compare <session id | transcript path> [--limit <n>] [--match <text>]
  analyze-session.mjs cost <session id | transcript path> [--topic <regex>]
  analyze-session.mjs cohort --marker <text> [--kind <text>] [--since <date>] [--topic <regex>]`;

// ---------------------------------------------------------------- files

function walk(dir) {
  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return walk(path);
    }

    return entry.name.endsWith('.jsonl') ? [path] : [];
  });
}

function transcripts() {
  const files = [...walk(CLAUDE_ROOT), ...walk(CODEX_ROOT)];

  return files
    .map((path) => ({ path, modified: statSync(path).mtimeMs }))
    .sort((a, b) => b.modified - a.modified)
    .map((file) => file.path);
}

function findTranscript(reference) {
  if (existsSync(reference)) {
    return resolve(reference);
  }

  const matches = transcripts().filter((path) => basename(path).includes(reference));
  if (matches.length === 1) {
    return matches[0];
  }

  const problem = matches.length === 0 ? 'No transcript' : `${matches.length} transcripts`;
  throw new Error(`${problem} matching "${reference}".\n${matches.join('\n')}`);
}

function readRecords(path) {
  const records = [];
  let unreadable = 0;

  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) {
      continue;
    }

    try {
      records.push(JSON.parse(line));
    } catch (error) {
      unreadable += 1;
      if (unreadable === 1) {
        console.error(`${path}: skipping unreadable line (${error.message})`);
      }
    }
  }

  return records;
}

// ---------------------------------------------------------------- text

function isJsonLike(text) {
  const start = text.trimStart()[0];

  return start === '{' || start === '[';
}

/** All readable text in a tool result, unwrapping JSON that was delivered as a string. */
function plainText(value) {
  if (typeof value === 'string') {
    if (!isJsonLike(value)) {
      return value;
    }

    try {
      return plainText(JSON.parse(value));
    } catch {
      // Not JSON after all (a log line starting with "["): the raw string is the content.
      return value;
    }
  }

  if (Array.isArray(value)) {
    return value.map(plainText).filter(Boolean).join('\n');
  }

  if (value && typeof value === 'object') {
    return Object.values(value).map(plainText).filter(Boolean).join('\n');
  }

  return '';
}

/** A tool result as delivered, with JSON structure intact for classifying what it holds. */
function deliveredText(value) {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(deliveredText).join('\n');
  }

  if (value?.content) {
    return deliveredText(value.content);
  }

  return value?.text ?? JSON.stringify(value ?? '');
}

function oneLine(text, length = 140) {
  const flat = String(text).replace(/\s+/g, ' ').trim();

  return flat.length > length ? `${flat.slice(0, length)}…` : flat;
}

function cell(text, length) {
  return oneLine(text, length).replaceAll('|', '\\|');
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function format(number) {
  return Math.round(number).toLocaleString('en-US');
}

// ---------------------------------------------------------------- Claude Code

function claudeSegment(role, block) {
  if (block.type === 'tool_result') {
    return {
      kind: 'tool_result',
      callId: block.tool_use_id,
      text: plainText(block.content),
    };
  }

  if (block.type !== 'text' || role === 'assistant') {
    return null;
  }

  const injected = role === 'system' || block.text.startsWith('<system-reminder>');

  return { kind: injected ? 'reminder' : 'prompt', text: block.text };
}

function claudeMessageSegments(message) {
  const blocks =
    typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content;

  return blocks.map((block) => claudeSegment(message.role, block)).filter(Boolean);
}

/** Rebuilds each captured API request: `keep` messages of its base, then the new `tail`. */
function claudeWireRequests(records) {
  const blobs = new Map();
  const shapes = new Map();
  const histories = new Map();
  const requests = [];

  for (const record of records) {
    if (record.type === 'api-request-blob') {
      blobs.set(record.hash, record.message);
    }

    if (record.type === 'api-request-shape') {
      shapes.set(record.shapeHash, record.shape);
    }

    if (record.type === 'api-request') {
      const kept = (histories.get(record.base) ?? []).slice(0, record.keep);
      const history = [...kept, ...record.tail];
      histories.set(record.id, history);

      const shape = shapes.get(record.shapeHash);
      if (shape?.tools?.length) {
        requests.push({
          shape,
          messages: history.map((hash) => blobs.get(hash)).filter(Boolean),
        });
      }
    }
  }

  return requests;
}

function claudeContext(records) {
  const requests = claudeWireRequests(records);
  if (requests.length === 0) {
    return claudeTranscriptContext(records);
  }

  const size = (request) => JSON.stringify(request.messages).length;
  const largest = requests.reduce((best, next) => (size(next) > size(best) ? next : best));
  const first = requests[0];
  const system = first.shape.system.map((block) => ({ kind: 'system', text: block.text }));
  const tools = new Map(
    requests
      .flatMap((request) => request.shape.tools)
      .map((tool) => [tool.name, { name: tool.name, text: JSON.stringify(tool) }]),
  );

  return {
    source: 'captured API requests (repeats use the largest request)',
    tools: [...tools.values()],
    initial: [...system, ...first.messages.flatMap(claudeMessageSegments)],
    segments: [...system, ...largest.messages.flatMap(claudeMessageSegments)],
  };
}

/** Older transcripts have no request capture, so harness injections are approximate. */
function claudeTranscriptContext(records) {
  const snapshot = records.find((record) => record.attachment?.type === 'prompt_snapshot');
  const system = (snapshot?.attachment.systemPrompt ?? []).map((text) => ({
    kind: 'system',
    text,
  }));
  const messages = records
    .filter((record) => record.type === 'user' && !record.isSidechain)
    .map((record) => claudeMessageSegments(record.message));

  return {
    source: 'transcript only (no request capture; tool definitions unknown)',
    tools: [],
    initial: [...system, ...(messages[0] ?? [])],
    segments: [...system, ...messages.flat()],
  };
}

function loadClaude(records) {
  const calls = new Map();
  const usage = new Map();
  const models = new Set();

  for (const record of records) {
    const content = record.message?.content;

    if (record.type === 'assistant') {
      const { id, model, usage: tokens } = record.message;
      models.add(model);
      if (tokens && !record.isSidechain) {
        const input =
          tokens.input_tokens +
          (tokens.cache_read_input_tokens ?? 0) +
          (tokens.cache_creation_input_tokens ?? 0);
        usage.set(id, { input, output: tokens.output_tokens });
      }

      for (const block of content.filter((item) => item.type === 'tool_use')) {
        calls.set(block.id, {
          id: block.id,
          name: block.name,
          input: JSON.stringify(block.input),
          command: block.input.command,
          time: record.timestamp,
          request: [...usage.keys()].indexOf(id),
          result: '',
          failed: false,
        });
      }
    }

    if (record.type === 'user' && Array.isArray(content)) {
      for (const block of content.filter((item) => item.type === 'tool_result')) {
        const call = calls.get(block.tool_use_id);
        if (call) {
          call.result = plainText(block.content);
          call.delivered = deliveredText(block.content);
          call.failed = block.is_error === true;
        }
      }
    }
  }

  return {
    provider: 'claude',
    models: [...models],
    calls: [...calls.values()],
    work: [...calls.values()].map((call) => ({ ...call, size: call.result.length })),
    resultNames: new Map([...calls.values()].map((call) => [call.id, call.name])),
    usage: [...usage.values()],
    compactions: records.filter((record) => record.subtype === 'compact_boundary').length,
    ...claudeContext(records),
  };
}

// ---------------------------------------------------------------- Codex

function codexCall(item, time) {
  const base = { id: item.id, time, failed: item.status === 'failed' };

  if (item.type === 'McpToolCall') {
    return {
      ...base,
      name: `mcp__${item.server}__${item.tool}`,
      input: JSON.stringify(item.arguments),
      result: plainText(item.result),
      delivered: deliveredText(item.result),
    };
  }

  if (item.type === 'CommandExecution') {
    const command = item.command.at(-1);

    return {
      ...base,
      name: 'shell',
      input: command,
      command,
      result: item.aggregated_output ?? '',
      failed: item.exit_code !== 0,
    };
  }

  if (item.type === 'FileChange') {
    const paths = Object.keys(item.changes).join(' ');

    return {
      ...base,
      name: 'file_change',
      input: paths,
      result: item.stdout ?? '',
    };
  }

  if (item.type === 'Extension') {
    return {
      ...base,
      name: item.kind,
      input: item.query ?? '',
      result: plainText(item.results),
    };
  }

  return null;
}

/** `exec` runs a script, so name it after the tools that script reaches. */
function codexCallName(payload) {
  const nested = [...String(payload.input ?? '').matchAll(/\btools\.(\w+)/g)].map(
    (match) => match[1],
  );
  const names = [...new Set(nested)].join(',');

  return names ? `${payload.name}:${names}` : payload.name;
}

/** Splits one model-visible output across the calls that produced it, by raw result size. */
function codexWork(calls, output, request) {
  const raw = sum(calls.map((call) => call.result.length)) || 1;

  return calls.map((call) => ({
    ...call,
    request,
    size: (output.length * call.result.length) / raw,
  }));
}

function codexSegments(payload) {
  if (payload.type === 'message' && payload.role !== 'assistant') {
    const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds ?? [];

    return payload.content.flatMap((block, index) => {
      // base_instructions is already read from the session metadata.
      if (kinds[index] === 'model.base_instructions' || !block.text) {
        return [];
      }

      const fromApp = payload.role === 'user' && !/^(<|# AGENTS\.md)/.test(block.text.trimStart());

      return [{ kind: fromApp ? 'prompt' : 'reminder', text: block.text }];
    });
  }

  if (payload.type?.endsWith('_call_output')) {
    return [
      {
        kind: 'tool_result',
        callId: payload.call_id,
        text: plainText(payload.output),
      },
    ];
  }

  return [];
}

function loadCodex(records) {
  const segments = [];
  const calls = [];
  const usage = [];
  const tools = new Map();
  const models = new Set();
  const resultNames = new Map();
  const invoked = new Set();
  const issued = new Map();
  const work = [];
  let nested = [];
  let initialCount = null;

  for (const { type, payload, timestamp } of records) {
    if (type === 'session_meta' && payload.base_instructions) {
      segments.push({ kind: 'system', text: payload.base_instructions.text });
    }

    if (type === 'turn_context') {
      models.add(payload.model);
    }

    if (type === 'token_usage_record') {
      usage.push({
        input: payload.usage.input_tokens,
        output: payload.usage.output_tokens,
      });
    }

    if (type === 'event_msg' && payload.type === 'item_completed') {
      const call = codexCall(payload.item, timestamp);
      if (call) {
        calls.push(call);
        nested.push(call);
      }
    }

    if (type !== 'response_item') {
      continue;
    }

    if (payload.type === 'additional_tools') {
      for (const namespace of payload.tools) {
        for (const tool of namespace.tools ?? [namespace]) {
          tools.set(tool.name, { name: tool.name, text: JSON.stringify(tool) });
        }
      }
    }

    if (payload.type.endsWith('_call') && payload.name) {
      invoked.add(payload.name);
      resultNames.set(payload.call_id, codexCallName(payload));
      issued.set(payload.call_id, payload.input ?? payload.arguments ?? '');
    }

    if (payload.type.endsWith('_call_output')) {
      const output = plainText(payload.output);
      const own = {
        name: resultNames.get(payload.call_id) ?? 'tool',
        input: String(issued.get(payload.call_id) ?? ''),
        result: output,
        delivered: deliveredText(payload.output),
      };
      work.push(...codexWork(nested.length > 0 ? nested : [own], output, usage.length - 1));
      nested = [];
    }

    const modelActed = payload.type.endsWith('_call') || payload.role === 'assistant';
    if (modelActed && initialCount === null) {
      initialCount = segments.length;
    }

    segments.push(...codexSegments(payload));
  }

  return {
    provider: 'codex',
    source: 'rollout (tool calls are the nested calls; repeats use model-visible output)',
    models: [...models],
    calls,
    work,
    resultNames,
    invoked,
    usage,
    tools: [...tools.values()],
    segments,
    initial: segments.slice(0, initialCount ?? segments.length),
    compactions: records.filter((record) => record.type === 'compacted').length,
  };
}

function loadSession(path) {
  const records = readRecords(path);
  const isCodex = records.some((record) => record.type === 'session_meta');
  const session = isCodex ? loadCodex(records) : loadClaude(records);
  const subagentDir = join(path.replace(/\.jsonl$/, ''), 'subagents');

  return { ...session, path, subagents: walk(subagentDir) };
}

// ---------------------------------------------------------------- source mapping

const HEADING = /^#{1,4} \S.*$/;

/** Markdown headings written literally in this checkout, with where each one is written. */
function repositoryHeadings() {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  }).trim();
  const listed = execFileSync('git', ['ls-files', '--', 'apps/*/src/*', 'packages/*/src/*'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const sources = listed
    .split('\n')
    .filter((file) => /\.(ts|tsx|md)$/.test(file))
    .filter((file) => !/(generated|__tests__|__snapshots__|__fixtures__|\.test\.)/.test(file));
  const headings = new Map();

  for (const file of sources) {
    const path = join(root, file);
    if (!existsSync(path)) {
      continue;
    }

    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const [match] of line.matchAll(/#{1,4} [^`'"\\$#]+/g)) {
          const heading = match.trim();
          const locations = headings.get(heading) ?? [];
          headings.set(heading, [...locations, `${file}:${index + 1}`]);
        }
      });
  }

  return headings;
}

function sourceOf(heading, headings) {
  const locations = headings.get(heading);
  if (!locations) {
    return null;
  }

  const more = locations.length > 3 ? ` (+${locations.length - 3} more)` : '';

  return `${locations.slice(0, 3).join(', ')}${more}`;
}

// ---------------------------------------------------------------- analysis

/** Lines tagged with their section and with the nearest heading this repository writes. */
function annotatedLines(segment, headings) {
  let section = '(start)';
  let anchor = null;
  let fenced = false;

  return segment.text.split('\n').map((line) => {
    if (line.trimStart().startsWith('```')) {
      fenced = !fenced;
    }

    if (!fenced && segment.kind !== 'tool_result' && HEADING.test(line)) {
      section = line.trim();
      if (headings.has(section)) {
        anchor = section;
      }
    }

    return { line, section, anchor: anchor ?? section };
  });
}

function sectionsOf(segments, headings) {
  const sections = [];

  segments.forEach((segment, index) => {
    let current = null;
    for (const { line, section } of annotatedLines(segment, headings)) {
      if (current?.heading !== section) {
        current = { index, kind: segment.kind, heading: section, chars: 0 };
        sections.push(current);
      }

      current.chars += line.length + 1;
    }
  });

  return sections;
}

function segmentLabel(segment, index, resultNames) {
  if (segment.kind === 'tool_definition') {
    return `${segment.name} definition`;
  }

  const name = segment.callId ? ` ${resultNames.get(segment.callId) ?? 'tool'}` : '';

  return `#${index} ${segment.kind}${name}`;
}

/** Runs of long lines that already appeared earlier in the same context. */
function findRepeats(session, headings) {
  const toolSegments = session.tools.map((tool) => ({
    kind: 'tool_definition',
    name: tool.name,
    text: plainText(tool.text),
  }));
  const seen = new Map();
  const runs = [];

  [...toolSegments, ...session.segments].forEach((segment, position) => {
    const index = position - toolSegments.length;
    const label = segmentLabel(segment, index, session.resultNames);
    let run = null;

    // Tool results have no template headings, so they group by the tool that returned them.
    const tool = segment.callId ? session.resultNames.get(segment.callId) : null;

    for (const { line, anchor: heading } of annotatedLines(segment, headings)) {
      const anchor = tool ?? heading;
      const unnumbered = segment.kind === 'tool_result' ? line.replace(LINE_NUMBER, '') : line;
      const key = unnumbered.replace(/\s+/g, ' ').trim();
      if (key.length < MIN_LINE) {
        continue;
      }

      const origin = seen.get(key);
      if (!origin) {
        seen.set(key, { label, kind: segment.kind, anchor });
        run = null;
        continue;
      }

      if (run?.origin.label !== origin.label) {
        run = {
          label,
          kind: segment.kind,
          anchor,
          origin,
          chars: 0,
          preview: key,
        };
        runs.push(run);
      }

      run.chars += key.length;
    }
  });

  return groupRepeats(runs);
}

function groupRepeats(runs) {
  const groups = new Map();

  for (const run of runs) {
    const key = [run.origin.kind, run.origin.anchor, run.kind, run.anchor].join('\u0000');
    const group = groups.get(key) ?? { ...run, key, chars: 0, times: 0 };
    group.chars += run.chars;
    group.times += 1;
    groups.set(key, group);
  }

  const minimum = (group) =>
    group.kind === 'tool_result' ? MIN_RESULT_REPEAT : MIN_INJECTED_REPEAT;

  return [...groups.values()]
    .filter((group) => group.chars >= minimum(group))
    .sort((a, b) => b.chars - a.chars);
}

function toolStats(calls) {
  const stats = new Map();

  for (const call of calls) {
    const stat = stats.get(call.name) ?? {
      name: call.name,
      calls: 0,
      failed: 0,
      chars: 0,
    };
    stat.calls += 1;
    stat.failed += call.failed ? 1 : 0;
    stat.chars += call.result.length;
    stats.set(call.name, stat);
  }

  return [...stats.values()].sort((a, b) => b.calls - a.calls);
}

function commandStats(calls) {
  const stats = new Map();

  for (const { command, result } of calls) {
    if (!command) {
      continue;
    }

    const words = command.replace(SHELL_PREAMBLE, '').split(/[\s;]+/);
    const program = ['git', 'pnpm', 'gh', 'npm'].includes(words[0])
      ? words.slice(0, 2).join(' ')
      : words[0];
    const stat = stats.get(program) ?? { program, calls: 0, chars: 0 };
    stat.calls += 1;
    stat.chars += result.length;
    stats.set(program, stat);
  }

  return [...stats.values()].sort((a, b) => b.calls - a.calls);
}

function identicalCalls(calls) {
  const counts = new Map();

  for (const call of calls) {
    const key = `${call.name} ${call.command ?? call.input}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]);
}

/** Sessions from the same agent or workflow open their task prompt the same way. */
function sessionKind(session) {
  const prompt =
    session.initial.findLast((segment) => segment.kind === 'prompt') ??
    session.initial.find((segment) => segment.kind === 'system');
  const lines = prompt?.text.split('\n').map((line) => line.trim()) ?? [];

  return lines.find(Boolean) ?? null;
}

// ---------------------------------------------------------------- carried cost

const DISCRIMINATORS = ['workItemType', 'taskType', 'typeKey', 'typeKeys', 'entityType', 'type'];

function parseInput(input) {
  try {
    return JSON.parse(input) ?? {};
  } catch {
    // Shell commands and scripts are not JSON; they have no discriminator.
    return {};
  }
}

/** The tool plus what it acted on, so `get_tool_guidance [DIAGRAM]` is its own row. */
function workLabel(work) {
  const name = work.name.split('__').at(-1);
  if (work.command) {
    return `${name}: ${commandStats([work])[0]?.program ?? ''}`;
  }

  const input = parseInput(work.input);
  const fromInput = DISCRIMINATORS.map((key) => input[key]).find(Boolean);
  const entities = input.entities?.map((entity) => entity.entityType) ?? [];
  const delivered = work.delivered ?? work.result;
  const fromEntity =
    (input.entityId || input.entities) && delivered.match(/"taskType":\s*"([A-Z_]+)"/)?.[1];
  const written = delivered.match(/"workItemType":\s*"([A-Z_]+)"/)?.[1];
  const subject = fromEntity || fromInput || written || [...new Set(entities)].join(',');

  return subject ? `${name} [${[subject].flat().join(',')}]` : name;
}

/**
 * Attributes every input token of every request to what put it in context. An item added after
 * request k is re-sent by each later request until a compaction, so its cost is size x resends.
 */
function carriedCost(session) {
  const { usage, work } = session;
  const items = [];
  const resets = usage
    .map((request, index) => (index > 0 && request.input < usage[index - 1].input ? index : null))
    .filter(Boolean);
  const carriers = (from) => (resets.find((reset) => reset > from) ?? usage.length) - from;
  const add = (label, tokens, from, detail) => {
    if (tokens > 0 && from < usage.length) {
      items.push({ label, tokens, carried: tokens * carriers(from), ...detail });
    }
  };

  add('initial context', usage[0]?.input ?? 0, 0);
  for (const reset of resets) {
    add('context after compaction', usage[reset].input, reset);
  }

  for (let index = 0; index < usage.length - 1; index += 1) {
    const growth = usage[index + 1].input - usage[index].input;
    if (growth <= 0) {
      continue;
    }

    const issued = work.filter((entry) => entry.request === index);
    const expectedResults = sum(issued.map((entry) => entry.size)) / CHARS_PER_TOKEN;
    const results =
      issued.length === 0
        ? 0
        : Math.max(growth - usage[index].output, Math.min(growth, expectedResults));
    const expectedArgs = sum(issued.map((entry) => entry.input.length)) / CHARS_PER_TOKEN;
    const args = Math.min(expectedArgs, growth - results);
    const totalSize = sum(issued.map((entry) => entry.size)) || 1;
    const totalInput = sum(issued.map((entry) => entry.input.length)) || 1;

    for (const entry of issued) {
      const tokens = (results * entry.size) / totalSize + (args * entry.input.length) / totalInput;
      add(workLabel(entry), tokens, index + 1, {
        request: index,
        input: entry.input,
        result: entry.delivered ?? entry.result,
      });
    }

    add('model reasoning, text and messages', growth - results - args, index + 1);
  }

  return items;
}

function byLabel(items) {
  const rows = new Map();

  for (const item of items) {
    const row = rows.get(item.label) ?? { label: item.label, count: 0, tokens: 0, carried: 0 };
    row.count += 1;
    row.tokens += item.tokens;
    row.carried += item.carried;
    rows.set(item.label, row);
  }

  return [...rows.values()].sort((a, b) => b.carried - a.carried);
}

function onTopic(item, topic) {
  return topic.test(item.label) || topic.test(item.input ?? '');
}

function reportCost(reference, { topic, json }) {
  const session = loadSession(findTranscript(reference));
  const items = carriedCost(session);
  if (json) {
    console.log(JSON.stringify({ path: session.path, usage: session.usage, items }));
    return;
  }

  const total = sum(session.usage.map((request) => request.input));
  const attributed = sum(items.map((item) => item.carried));
  const share = (value) => `${((100 * value) / total).toFixed(1)}%`;

  console.log(`# Carried cost

${overview(session)}
- Attributed ${share(attributed)} of input tokens. Per-item sizes are estimates split from measured context growth.
${topic ? `- Topic /${topic.source}/: ${share(sum(items.filter((item) => onTopic(item, topic)).map((item) => item.carried)))} of input tokens (matched on tool, subject or input)\n` : ''}
${table(
  ['what entered context', 'times', 'tokens added', 'tokens carried', 'share'],
  byLabel(items)
    .slice(0, 40)
    .map((row) => [
      cell(row.label, 90),
      row.count,
      format(row.tokens),
      format(row.carried),
      share(row.carried),
    ]),
)}`);
}

function startedOn(path) {
  return readFileSync(path, 'utf8').match(/"timestamp":\s*"(\d{4}-\d{2}-\d{2})/)?.[1] ?? '';
}

/** Sessions of one kind and provider, split by whether their first prompt carries a marker. */
function compareCohorts({ marker, kind, since, topic }) {
  const needle = JSON.stringify(kind ?? marker).slice(1, -1);
  const groups = new Map();

  for (const path of transcripts()) {
    if (since && statSync(path).mtime.toISOString() < since) {
      continue;
    }

    const text = readFileSync(path, 'utf8');
    if (kind && !text.includes(needle)) {
      continue;
    }

    const session = loadSession(path);
    const matchesKind = !kind || sessionKind(session)?.includes(kind);
    if (!matchesKind || session.usage.length === 0 || (since && startedOn(path) < since)) {
      continue;
    }

    const marked = session.initial.some((segment) => segment.text.includes(marker));
    const key = `${session.provider} ${sessionKind(session)}`;
    const group = groups.get(key) ?? { with: [], without: [] };
    group[marked ? 'with' : 'without'].push({
      requests: session.usage.length,
      total: sum(session.usage.map((request) => request.input)),
      items: carriedCost(session),
    });
    groups.set(key, group);
  }

  for (const [key, group] of groups) {
    if (group.with.length > 0 && group.without.length > 0) {
      printCohort(key, group, topic);
    }
  }
}

function printCohort(key, group, topic) {
  const sides = [group.without, group.with];
  const perSession = sides.map((sessions) => {
    const items = sessions.flatMap((session) => session.items);

    return new Map(
      byLabel(items).map((row) => [
        row.label,
        { carried: row.carried / sessions.length, count: row.count / sessions.length },
      ]),
    );
  });
  const labels = [...new Set(perSession.flatMap((rows) => [...rows.keys()]))];
  const value = (side, label, field) => perSession[side].get(label)?.[field] ?? 0;
  const change = (label) => value(1, label, 'carried') - value(0, label, 'carried');
  const summary = (name, read) => [name, ...sides.map((sessions) => format(read(sessions)))];
  const rows = [
    summary('sessions', (sessions) => sessions.length),
    summary('median requests', (sessions) => median(sessions.map((s) => s.requests))),
    summary('median input tokens', (sessions) => median(sessions.map((s) => s.total))),
    summary('mean input tokens', (sessions) => sum(sessions.map((s) => s.total)) / sessions.length),
  ];

  if (topic) {
    rows.push(
      summary(`mean carried on /${topic.source}/`, (sessions) => {
        const matched = sessions.flatMap((s) => s.items.filter((item) => onTopic(item, topic)));

        return sum(matched.map((item) => item.carried)) / sessions.length;
      }),
    );
  }

  console.log(`## ${key}

${table(['measure', 'without marker', 'with marker'], rows)}
${table(
  ['what entered context', 'times/session', 'carried/session', 'change'],
  labels
    .sort((a, b) => Math.abs(change(b)) - Math.abs(change(a)))
    .slice(0, 25)
    .map((label) => [
      cell(label, 90),
      `${value(0, label, 'count').toFixed(1)} → ${value(1, label, 'count').toFixed(1)}`,
      `${format(value(0, label, 'carried'))} → ${format(value(1, label, 'carried'))}`,
      `${change(label) >= 0 ? '+' : ''}${format(change(label))}`,
    ]),
)}`);
}

// ---------------------------------------------------------------- output

function table(columns, rows) {
  if (rows.length === 0) {
    return '_None found._\n';
  }

  const header = `| ${columns.join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |`;

  return `${header}\n${rows.map((row) => `| ${row.join(' | ')} |`).join('\n')}\n`;
}

function overview(session) {
  const inputs = session.usage.map((request) => request.input);

  return [
    `- Transcript: \`${session.path}\``,
    `- Provider: ${session.provider} (${session.models.join(', ')})`,
    `- Context source: ${session.source}`,
    `- Kind: \`${sessionKind(session)}\``,
    `- Model requests: ${format(inputs.length)}; tool calls: ${format(session.calls.length)}; compactions: ${session.compactions}`,
    `- Input tokens per request: first ${format(inputs[0] ?? 0)}, peak ${format(Math.max(0, ...inputs))}`,
    `- Total tokens: input ${format(sum(inputs))} (cached included), output ${format(sum(session.usage.map((request) => request.output)))}`,
    `- Subagent transcripts (analyze separately): ${session.subagents.join(', ') || 'none'}`,
  ].join('\n');
}

function repeatTable(repeats) {
  return table(
    ['chars', 'runs', 'first copy', 'repeated in', 'starts'],
    repeats
      .slice(0, 25)
      .map((repeat) => [
        format(repeat.chars),
        repeat.times,
        cell(`${repeat.origin.label} › ${repeat.origin.anchor}`, 90),
        cell(`${repeat.label} › ${repeat.anchor}`, 90),
        cell(repeat.preview, 90),
      ]),
  );
}

function renderReport(session, headings) {
  const { initial } = session;
  const sections = sectionsOf(initial, headings).filter(
    (section) => section.chars >= MIN_LISTED_SECTION,
  );
  const repeats = findRepeats(session, headings);
  const stats = toolStats(session.calls);
  const used = session.invoked ?? new Set(session.calls.map((call) => call.name));
  const tools = [...session.tools].sort((a, b) => b.text.length - a.text.length);
  const unused = tools.filter((tool) => !used.has(tool.name));
  const largest = [...session.calls].sort((a, b) => b.result.length - a.result.length);

  return `# Session report

${overview(session)}

Sizes are characters (roughly 4 per token). Source locations come from the current checkout, which may differ from the code that ran.

## Initial context: ${format(sum(initial.map((segment) => segment.text.length)))} chars

Sections of ${MIN_LISTED_SECTION}+ chars, in the order sent. "—" means harness-injected text, or a heading not written literally in the repo (user data or a built heading). A match is a lead: common headings can match unrelated code.

${table(
  ['segment', 'kind', 'chars', 'section', 'written at'],
  sections.map((section) => [
    section.index,
    section.kind,
    format(section.chars),
    cell(section.heading, 80),
    (section.kind !== 'reminder' && sourceOf(section.heading, headings)) || '—',
  ]),
)}
## Repeats inside injected context

${repeatTable(repeats.filter((repeat) => repeat.kind !== 'tool_result'))}
## Tool results repeating earlier context

${repeatTable(repeats.filter((repeat) => repeat.kind === 'tool_result'))}
## Tool use

${table(
  ['tool', 'calls', 'failed', 'result chars'],
  stats.map((stat) => [stat.name, stat.calls, stat.failed, format(stat.chars)]),
)}
### Shell commands

${table(
  ['program', 'calls', 'result chars'],
  commandStats(session.calls)
    .slice(0, 20)
    .map((stat) => [cell(stat.program, 40), stat.calls, format(stat.chars)]),
)}
### Identical calls (often legitimate; read the context before flagging)

${table(
  ['times', 'call'],
  identicalCalls(session.calls)
    .slice(0, 15)
    .map(([call, count]) => [count, cell(call, 160)]),
)}
### Largest results

${table(
  ['call #', 'tool', 'chars', 'input'],
  largest
    .slice(0, 15)
    .map((call) => [
      session.calls.indexOf(call) + 1,
      call.name,
      format(call.result.length),
      cell(call.input, 120),
    ]),
)}
## Tool definitions: ${format(sum(tools.map((tool) => tool.text.length)))} chars

Never called: ${unused.length} of ${tools.length} (${format(sum(unused.map((tool) => tool.text.length)))} chars). For Codex, tools reached through \`exec\` are not listed separately.

${table(
  ['tool', 'definition chars', 'called'],
  tools.map((tool) => [tool.name, format(tool.text.length), used.has(tool.name) ? 'yes' : 'no']),
)}`;
}

function writeReport(reference, out) {
  const headings = repositoryHeadings();
  const session = loadSession(findTranscript(reference));
  const directory = out ?? join(tmpdir(), 'analyze-session', basename(session.path, '.jsonl'));
  mkdirSync(directory, { recursive: true });

  const context = session.initial.map(
    (segment, index) => `<<<<< segment #${index} (${segment.kind}) >>>>>\n${segment.text}`,
  );
  const tools = session.tools.map((tool) => tool.text);
  const calls = session.calls.map((call, index) =>
    [
      index + 1,
      call.time,
      call.name,
      call.result.length,
      call.failed ? 'failed' : '',
      oneLine(call.input, 300),
    ].join('\t'),
  );

  const files = {
    'report.md': renderReport(session, headings),
    'context.md': context.join('\n\n'),
    'tools.jsonl': tools.join('\n'),
    'calls.tsv': ['seq\ttime\ttool\tresult_chars\tfailed\tinput', ...calls].join('\n'),
  };

  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(directory, name), `${content}\n`, { mode: 0o600 });
    console.log(join(directory, name));
  }
}

function listSessions({ match, limit }) {
  const headings = repositoryHeadings();
  let listed = 0;

  for (const path of transcripts()) {
    if (listed >= limit) {
      break;
    }

    if (match && !readFileSync(path, 'utf8').includes(match)) {
      continue;
    }

    const session = loadSession(path);
    const modified = statSync(path).mtime.toISOString().slice(0, 16);
    console.log(
      [
        modified,
        session.provider,
        `${session.calls.length} calls`,
        oneLine(sessionKind(session) ?? '(no prompt)', 70),
        path,
      ].join('\t'),
    );
    listed += 1;
  }
}

function similarSessions(target, kind, headings, { match, limit }) {
  const needle = JSON.stringify(match ?? kind).slice(1, -1);
  const sessions = [target];

  for (const path of transcripts()) {
    if (sessions.length >= limit) {
      break;
    }

    if (path === target.path || !readFileSync(path, 'utf8').includes(needle)) {
      continue;
    }

    const session = loadSession(path);
    if (match || sessionKind(session) === kind) {
      sessions.push(session);
    }
  }

  return sessions;
}

function compareSessions(reference, options) {
  const headings = repositoryHeadings();
  const target = loadSession(findTranscript(reference));
  const kind = sessionKind(target);
  const sessions = similarSessions(target, kind, headings, options);

  const repeats = sessions.map((session) => findRepeats(session, headings));
  const recurrence = repeats[0].map((repeat) => {
    const matches = repeats.flatMap((list) => list.filter((other) => other.key === repeat.key));

    return {
      repeat,
      sessions: matches.length,
      chars: median(matches.map((m) => m.chars)),
    };
  });

  const stats = sessions.map((session) => toolStats(session.calls));
  const toolRows = stats[0].map((stat) => {
    const counts = stats.map((list) => list.find((other) => other.name === stat.name)?.calls ?? 0);

    return [
      stat.name,
      stat.calls,
      median(counts),
      Math.max(...counts),
      counts.filter((count) => count > 0).length,
    ];
  });

  console.log(`# ${sessions.length} sessions ${options.match ? `containing "${options.match}"` : `of kind "${kind}"`}

## Do the target's repeats recur?

${table(
  ['sessions', 'median chars', 'first copy', 'repeated in'],
  recurrence
    .sort((a, b) => b.sessions * b.chars - a.sessions * a.chars)
    .slice(0, 25)
    .map(({ repeat, sessions: count, chars }) => [
      count,
      format(chars),
      cell(`${repeat.origin.kind} › ${repeat.origin.anchor}`, 90),
      cell(`${repeat.kind} › ${repeat.anchor}`, 90),
    ]),
)}
## Is the target's tool use typical?

${table(['tool', 'target calls', 'median', 'max', 'sessions using'], toolRows)}
## Sessions

${table(
  ['tool calls', 'first input tokens', 'transcript'],
  sessions.map((session) => [
    session.calls.length,
    format(session.usage[0]?.input ?? 0),
    session.path,
  ]),
)}`);
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      match: { type: 'string' },
      limit: { type: 'string' },
      out: { type: 'string' },
      topic: { type: 'string' },
      marker: { type: 'string' },
      kind: { type: 'string' },
      since: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const [command, reference] = positionals;
  const limit = Number(values.limit ?? 20);
  const topic = values.topic ? new RegExp(values.topic, 'i') : null;

  if (command === 'list') {
    listSessions({ match: values.match, limit });
  } else if (command === 'report' && reference) {
    writeReport(reference, values.out);
  } else if (command === 'compare' && reference) {
    compareSessions(reference, { match: values.match, limit });
  } else if (command === 'cost' && reference) {
    reportCost(reference, { topic, json: values.json });
  } else if (command === 'cohort' && values.marker) {
    compareCohorts({ ...values, topic });
  } else {
    console.error(USAGE);
    process.exitCode = 1;
  }
}

main();
