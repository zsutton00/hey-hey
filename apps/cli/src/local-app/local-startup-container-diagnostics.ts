import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { LOCAL_PROJECT } from './compose';
import { safeStartupCause } from './startup-diagnostic-boundary';
import { SERVICE_LOG_TAIL_LINES as TAIL_LINES, summarizeServiceLog } from './service-log-summary';

const execute = promisify(execFile);
const limits = { timeout: 5000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' as const };
const SERVICES = ['api', 'ui', 'postgres', 'redis', 'graph-search'] as const;
const MAX_CONTAINERS_PER_SERVICE = 2;
const SINCE = '2h';

const containerRow = z.object({
  id: z.string().regex(/^[a-f0-9]{6,64}$/u),
  service: z.enum(SERVICES),
});
async function discoverContainers(project: string) {
  const listing = await execute(
    'docker',
    [
      'ps',
      '-a',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.ID}} {{.Label "com.docker.compose.service"}}',
    ],
    limits,
  );
  const rows = listing.stdout
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const [id, service] = line.trim().split(' ');
      return containerRow.safeParse({ id, service });
    });
  return {
    containers: rows.flatMap((row) => (row.success ? [row.data] : [])),
    unrecognizedRows: rows.filter((row) => !row.success).length,
  };
}

/**
 * Bounded evidence about why a launch failed inside a container: warning-or-worse log events
 * reduced to identifiers and cause codes, plus the closed-vocabulary codes found in raw output.
 * Always returns records, including the specific reason when nothing could be collected.
 */
export async function collectLocalStartupContainerDiagnostics(
  project = LOCAL_PROJECT,
): Promise<Array<Record<string, unknown>>> {
  let discovered: Awaited<ReturnType<typeof discoverContainers>>;
  try {
    discovered = await discoverContainers(project);
  } catch (error) {
    const cause = safeStartupCause(error);
    return [
      {
        kind: 'local_startup_collection',
        reasonCode: cause.code === 'ENOENT' ? 'docker_unavailable' : 'docker_discovery_failed',
        error: cause,
      },
    ];
  }

  if (discovered.containers.length === 0) {
    return [{ kind: 'local_startup_collection', reasonCode: 'containers_absent' }];
  }

  const records: Array<Record<string, unknown>> = [];
  const perService = new Map<string, number>();
  let omittedContainers = 0;
  for (const { id, service } of discovered.containers) {
    const containerIndex = perService.get(service) ?? 0;
    if (containerIndex >= MAX_CONTAINERS_PER_SERVICE) {
      omittedContainers += 1;
      continue;
    }
    perService.set(service, containerIndex + 1);
    try {
      const output = await execute(
        'docker',
        ['logs', '--since', SINCE, '--tail', String(TAIL_LINES), id],
        limits,
      );
      records.push({
        kind: 'local_startup_container',
        service,
        containerIndex,
        since: SINCE,
        tailLines: TAIL_LINES,
        ...summarizeServiceLog(`${output.stdout}\n${output.stderr}`),
      });
    } catch (error) {
      records.push({
        kind: 'local_startup_container',
        service,
        containerIndex,
        reasonCode: 'container_collection_failed',
        error: safeStartupCause(error),
        evidenceIncomplete: true,
      });
    }
  }

  records.push({
    kind: 'local_startup_collection',
    reasonCode: 'collected',
    containerCount: discovered.containers.length,
    omittedContainers,
    unrecognizedContainers: discovered.unrecognizedRows,
  });
  return records;
}
