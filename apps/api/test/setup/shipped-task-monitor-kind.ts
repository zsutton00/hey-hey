import { readFileSync } from 'fs';
import { resolve } from 'path';

const FLYWAY_DIR = resolve(__dirname, '../../db/flyway');
const TEST_KIND_MIGRATION = 'V2026.11.29.204257__publish_test_monitor_kind.sql';
const TEST_SETUP_NEEDED_MIGRATION =
  'V2026.12.13.072231__declare_test_monitor_setup_needed_verdict.sql';
const TEST_NOT_RUN_MIGRATION =
  'V2026.12.27.193000__declare_test_monitor_not_run_verdict.sql';

function dollarQuotedJson(file: string, tag: string): unknown {
  const sql = readFileSync(resolve(FLYWAY_DIR, file), 'utf8');
  const literal = new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`).exec(
    sql,
  )?.[1];
  if (literal === undefined) {
    throw new Error(`${file} does not publish a $${tag}$ literal`);
  }
  return JSON.parse(literal);
}

/**
 * The `task` monitor kind the shipped migrations publish on the canonical
 * TASK_MONITOR template, composed in migration order: the Task kind, then its
 * policies for any key the kind does not already declare.
 */
export function shippedTaskMonitorKind(): Record<string, unknown> {
  const kind = dollarQuotedJson(
    'V2026.11.13.064226__publish_task_monitor_task_kind.sql',
    'kind',
  ) as {
    allowedLaunchMethods: string[];
    allowedRuntimeProviders: string[];
  };
  const policies = dollarQuotedJson(
    'V2026.11.15.224545__publish_task_monitor_kind_policies.sql',
    'policies',
  ) as Record<string, unknown>;
  return {
    ...(dollarQuotedJson(
      'V2026.11.16.102036__publish_monitor_acceptance_effects.sql',
      'acceptance',
    ) as Record<string, unknown>),
    ...policies,
    ...kind,
    allowedNodeRoles: ['work-item'],
    // A later migration removes Plan and publishes no literal of its own.
    allowedLaunchMethods: kind.allowedLaunchMethods.filter(
      (method) => method !== 'plan',
    ),
    allowedRuntimeProviders: [
      ...kind.allowedRuntimeProviders,
      ...(dollarQuotedJson(
        'V2026.11.29.054821__allow_antigravity_for_task_monitors.sql',
        'providers',
      ) as string[]),
    ],
    allowAddingAfterStart: dollarQuotedJson(
      'V2026.11.29.050042__publish_task_monitor_append_policy.sql',
      'append_policy',
    ),
    setupSettings: dollarQuotedJson(
      'V2026.11.29.043827__publish_task_monitor_setup_settings.sql',
      'settings',
    ),
    display: dollarQuotedJson(TEST_KIND_MIGRATION, 'display'),
  };
}

/** The `test` monitor kind the shipped migrations publish beside Task. */
export function shippedTestMonitorKind(): Record<string, unknown> {
  const kind = dollarQuotedJson(TEST_KIND_MIGRATION, 'kind') as {
    display: { verdicts: Array<{ verdict: string }> };
  };
  const notRun = dollarQuotedJson(TEST_NOT_RUN_MIGRATION, 'verdict');
  return {
    ...kind,
    display: {
      ...kind.display,
      verdicts: [
        // The migration lists Not run just before Blocked.
        ...kind.display.verdicts.flatMap((declared) =>
          declared.verdict === 'BLOCKED' ? [notRun, declared] : [declared],
        ),
        dollarQuotedJson(TEST_SETUP_NEEDED_MIGRATION, 'verdict'),
      ],
    },
  };
}

/** The monitor kinds the shipped migrations publish, in declared order. */
export function shippedTaskMonitorKinds(): Array<Record<string, unknown>> {
  return [shippedTaskMonitorKind(), shippedTestMonitorKind()];
}
