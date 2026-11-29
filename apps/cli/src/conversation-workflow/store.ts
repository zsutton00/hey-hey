import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { LocalPromptType, type ReviewedCodingPlan } from '@hey-hey/contracts/agent-bridge';
import { z } from 'zod/v4';

import { version as applicationVersion } from '../../package.json';
import { CompatibilityValidationError, DurableDataCompatibilityReader } from '../durable-data';
import type { ServerLogger } from '../server/logger';
import type { LocalAnyPromptPayload } from '../shared/agent-bridge-contract/contract';
import { CodingPlanVersionSchema } from '../generated/coding-plan.schemas';
import type { DeliveredConversationWorkflowEvent } from './events';
import { definesWorkflowStep } from './definition';
import type { ConversationWorkflowRegistry } from './registry';

export const CONVERSATION_WORKFLOW_DATABASE_FILE = 'conversation-workflows.sqlite';

/** Version of the routing payload saved on each workflow row. */
const ROUTING_SCHEMA_VERSION = 1;

// Keep unreadable rows eligible for the compatibility reader's diagnostics.
// The CASE also keeps malformed JSON from breaking index creation or writes.
const RECOVERABLE_WORKFLOW = `active = 1 AND CASE
  WHEN NOT json_valid(routing) THEN 1
  WHEN json_extract(routing, '$.schemaVersion') IS NOT ${ROUTING_SCHEMA_VERSION} THEN 1
  ELSE json_type(routing, '$.routing.unstartedTurnRequest') IS NOT 'null'
END`;

/** Table layout migrations; entry N moves `PRAGMA user_version` from N to N + 1. */
const LAYOUT_MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE workflows (
    workflow_id TEXT PRIMARY KEY,
    workflow_type TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    agent_session_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    active INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    routing TEXT NOT NULL
  );
  CREATE UNIQUE INDEX workflows_active_conversation
    ON workflows (conversation_id) WHERE active = 1;
  CREATE TABLE consumed_inputs (
    workflow_id TEXT NOT NULL REFERENCES workflows (workflow_id),
    input_id TEXT NOT NULL,
    input_kind TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (workflow_id, input_id)
  );
  `,
  // The signed operation that delivered a person's input, so a re-signed retry can be
  // matched to it. Turn outcomes, and inputs saved before this layout, have none.
  `
  ALTER TABLE consumed_inputs ADD COLUMN operation_id TEXT;
  ALTER TABLE consumed_inputs ADD COLUMN operation_fingerprint TEXT;
  `,
  `
  CREATE INDEX workflows_recoverable ON workflows (workflow_id)
    WHERE ${RECOVERABLE_WORKFLOW};
  `,
  `CREATE TABLE pending_approvals (
    operation_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
    workflow_id TEXT NOT NULL UNIQUE REFERENCES workflows(workflow_id),
    run_id TEXT NOT NULL UNIQUE, event TEXT NOT NULL
  );`,
  'ALTER TABLE consumed_inputs ADD COLUMN refusal_reason TEXT;',
];

const approvalEventSchema = z.object({
  type: z.literal('review_answer'),
  messageId: z.string(),
  step: z.string(),
  action: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  reviewedCodingPlan: z
    .object({
      versionMessageId: z.string(),
      approvedVersion: z.custom<ReviewedCodingPlan['approvedVersion']>(
        (value) => CodingPlanVersionSchema.safeParse(value).success,
      ),
      planningDiscussion: z.string(),
    })
    .optional(),
});

/** Handler inputs are the handler's to check, when Run builds the Turn. */
const isPromptPayload = (value: unknown): value is LocalAnyPromptPayload =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const turnRequestSchema = z.strictObject({
  promptType: z.enum(LocalPromptType),
  payload: z.custom<LocalAnyPromptPayload>(isPromptPayload),
});

/**
 * What is needed to route the next input. Review content stays on its Hey Hey
 * records, apart from a requested Turn's inputs, held only until it starts.
 */
const routingSchema = z.strictObject({
  step: z.string().min(1),
  awaitedTurnRequestId: z.string().min(1).nullable(),
  unstartedTurnRequest: turnRequestSchema.nullable(),
  references: z.record(z.string(), z.string()),
});
export type ConversationWorkflowRouting = z.infer<typeof routingSchema>;

/** The saved envelope; its header is read before the routing it carries is trusted. */
const savedRoutingSchema = z.object({
  schemaVersion: z.number().int().positive(),
  writerApplicationVersion: z.string().nullable(),
  routing: z.json(),
});

const layoutVersionSchema = z.object({ user_version: z.number().int().nonnegative() });
const workflowIdSchema = z.object({ workflow_id: z.string() });

const workflowRowSchema = z.object({
  workflow_id: z.string(),
  workflow_type: z.string(),
  conversation_id: z.string(),
  agent_session_id: z.string(),
  run_id: z.string(),
  active: z.number(),
  revision: z.number(),
  routing: z.string(),
});

export interface ConversationWorkflowBinding {
  readonly workflowId: string;
  readonly workflowType: string;
  readonly conversationId: string;
  readonly agentSessionId: string;
  readonly runId: string;
}

export interface StoredConversationWorkflow extends ConversationWorkflowBinding {
  readonly active: boolean;
  readonly revision: number;
  readonly routing: ConversationWorkflowRouting;
}

export type ConversationWorkflowRead =
  | { readonly status: 'ready'; readonly workflow: StoredConversationWorkflow }
  | {
      readonly status: 'unavailable';
      readonly binding: ConversationWorkflowBinding;
      readonly reason: string;
    }
  | { readonly status: 'not_found' };

export type ConversationWorkflowInsert =
  | { readonly status: 'created' }
  | { readonly status: 'already_created'; readonly workflowId: string }
  | { readonly status: 'conversation_busy'; readonly workflowId: string };

/** The signed operation that carried a person's input to this CLI. */
export interface ConversationWorkflowOperation {
  readonly operationId: string;
  readonly operationFingerprint: string;
}

export interface ConsumedConversationWorkflowInput {
  readonly inputId: string;
  readonly kind: string;
  readonly operation?: ConversationWorkflowOperation;
}

/** A workflow of the conversation and session that already applied an input, finished or not. */
export interface ConversationWorkflowInputConsumer {
  readonly workflowId: string;
  readonly active: boolean;
  /** Null for an input saved before operations were recorded. */
  readonly operation: ConversationWorkflowOperation | null;
  readonly refusalReason: string | null;
}

/**
 * Whether an input already applied under one signed operation is now arriving under
 * another. An input saved before operations were recorded matches any operation.
 */
export const isDifferentOperation = (
  applied: ConversationWorkflowOperation | null,
  arriving: ConversationWorkflowOperation,
): boolean =>
  applied !== null &&
  (applied.operationId !== arriving.operationId ||
    applied.operationFingerprint !== arriving.operationFingerprint);

const toOperation = (row: {
  operation_id: string | null;
  operation_fingerprint: string | null;
}): ConversationWorkflowOperation | null =>
  row.operation_id !== null && row.operation_fingerprint !== null
    ? { operationId: row.operation_id, operationFingerprint: row.operation_fingerprint }
    : null;

const consumedOperationRowSchema = z.object({
  operation_id: z.string().nullable(),
  operation_fingerprint: z.string().nullable(),
  refusal_reason: z.string().nullable(),
});

const consumerRowSchema = consumedOperationRowSchema.extend({
  workflow_id: z.string(),
  active: z.number(),
});

/** The whole database cannot be used. Its file is left as it was found. */
export class ConversationWorkflowStoreUnavailableError extends Error {
  public constructor(filePath: string, cause: unknown) {
    super(
      `Conversation workflow storage at ${filePath} is unavailable: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = 'ConversationWorkflowStoreUnavailableError';
  }
}

const encodeRouting = (routing: ConversationWorkflowRouting): string =>
  JSON.stringify({
    schemaVersion: ROUTING_SCHEMA_VERSION,
    writerApplicationVersion: applicationVersion,
    // Parsed on the way in too, so a definition cannot save what this CLI could not read back.
    routing: routingSchema.parse(routing),
  });

const readLayoutVersion = (database: DatabaseSync): number => {
  const version = layoutVersionSchema.parse(
    database.prepare('PRAGMA user_version').get(),
  ).user_version;
  if (version > LAYOUT_MIGRATIONS.length) {
    throw new Error(
      `Database layout version ${String(version)} was written by a newer Hey Hey CLI; this CLI reads up to ${String(LAYOUT_MIGRATIONS.length)}.`,
    );
  }

  return version;
};

const inTransaction = <T>(database: DatabaseSync, operation: () => T): T => {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');

    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
};

/** Owns the SQLite file holding each conversation workflow's position and consumed inputs. */
export class ConversationWorkflowStore {
  private database: DatabaseSync | null = null;

  public constructor(
    private readonly filePath: string,
    private readonly registry: ConversationWorkflowRegistry,
    private readonly logger: ServerLogger,
  ) {}

  /** Saves a new binding and its first position together. */
  public insert(
    binding: ConversationWorkflowBinding,
    routing: ConversationWorkflowRouting,
    active: boolean,
  ): ConversationWorkflowInsert {
    const database = this.open();

    return inTransaction(database, (): ConversationWorkflowInsert => {
      const sameLaunch = database
        .prepare(
          `SELECT workflow_id FROM workflows
           WHERE conversation_id = ? AND agent_session_id = ? AND run_id = ? AND workflow_type = ?`,
        )
        .get(binding.conversationId, binding.agentSessionId, binding.runId, binding.workflowType);
      if (sameLaunch) {
        return {
          status: 'already_created',
          workflowId: workflowIdSchema.parse(sameLaunch).workflow_id,
        };
      }
      const activeWorkflowId = this.findActiveId(binding.conversationId);
      if (activeWorkflowId) {
        return { status: 'conversation_busy', workflowId: activeWorkflowId };
      }
      database
        .prepare(
          `INSERT INTO workflows
             (workflow_id, workflow_type, conversation_id, agent_session_id, run_id,
              active, revision, routing)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          binding.workflowId,
          binding.workflowType,
          binding.conversationId,
          binding.agentSessionId,
          binding.runId,
          active ? 1 : 0,
          encodeRouting(routing),
        );

      return { status: 'created' };
    });
  }

  /**
   * Every unfinished workflow, or only those bound to one Run. A machine that never
   * saved one gets no database file.
   */
  public listActiveIds(runId?: string): string[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    const database = this.open();
    const rows =
      runId === undefined
        ? database.prepare('SELECT workflow_id FROM workflows WHERE active = 1').all()
        : database
            .prepare('SELECT workflow_id FROM workflows WHERE active = 1 AND run_id = ?')
            .all(runId);

    return rows.map((row) => workflowIdSchema.parse(row).workflow_id);
  }

  public listRecoverableIds(): string[] {
    if (!existsSync(this.filePath)) {
      return [];
    }

    const rows = this.open()
      .prepare(`SELECT workflow_id FROM workflows WHERE ${RECOVERABLE_WORKFLOW}`)
      .all();
    return rows.map((row) => workflowIdSchema.parse(row).workflow_id);
  }

  public findActiveId(conversationId: string): string | null {
    const row = this.open()
      .prepare('SELECT workflow_id FROM workflows WHERE conversation_id = ? AND active = 1')
      .get(conversationId);

    return row ? workflowIdSchema.parse(row).workflow_id : null;
  }

  /**
   * Reads one workflow through the durable-data compatibility boundary. A row
   * this CLI cannot read is reported and left unchanged; other rows are unaffected.
   */
  public async read(workflowId: string): Promise<ConversationWorkflowRead> {
    const database = this.open();
    const found = database.prepare('SELECT * FROM workflows WHERE workflow_id = ?').get(workflowId);
    if (!found) {
      return { status: 'not_found' };
    }
    const row = workflowRowSchema.parse(found);
    const binding: ConversationWorkflowBinding = {
      workflowId: row.workflow_id,
      workflowType: row.workflow_type,
      conversationId: row.conversation_id,
      agentSessionId: row.agent_session_id,
      runId: row.run_id,
    };
    const sourcePath = `${this.filePath}#workflows/${workflowId}`;
    const reader = new DurableDataCompatibilityReader(applicationVersion, (diagnostic) =>
      this.logger.error('local.conversation_workflow.incompatible', {
        ...binding,
        familyId: diagnostic.familyId,
        reason: diagnostic.reason,
        sourceSchemaVersion: diagnostic.sourceSchemaVersion,
        currentSchemaVersion: diagnostic.currentSchemaVersion,
        writerApplicationVersion: diagnostic.writerApplicationVersion,
        readerApplicationVersion: diagnostic.readerApplicationVersion,
        error: diagnostic.errorMessage,
        preserved: true,
      }),
    );
    const result = await reader.open<ConversationWorkflowRouting>({
      familyId: `conversation-workflow:${workflowId}`,
      currentSchemaVersion: ROUTING_SCHEMA_VERSION,
      readSource: () =>
        Promise.resolve({
          paths: [sourcePath],
          bytesByPath: new Map([[sourcePath, Buffer.from(row.routing, 'utf8')]]),
        }),
      decodeSource: (source) => {
        const saved = savedRoutingSchema.parse(JSON.parse(row.routing));

        return {
          source,
          sourceSchemaVersion: saved.schemaVersion,
          writerApplicationVersion: saved.writerApplicationVersion,
          payload: saved.routing,
        };
      },
      migrations: new Map(),
      validateCurrent: (payload) => {
        const routing = routingSchema.parse(payload);
        const definition = this.registry.get(row.workflow_type);
        if (!definition || !definesWorkflowStep(definition, routing.step)) {
          throw new CompatibilityValidationError(
            'production_codec_rejected',
            `No registered "${row.workflow_type}" workflow has step "${routing.step}".`,
          );
        }

        return routing;
      },
      promoteAtomically: ({ value }) =>
        new Promise<void>((resolve) => {
          inTransaction(database, () => {
            const promoted = database
              .prepare('UPDATE workflows SET routing = ? WHERE workflow_id = ? AND routing = ?')
              .run(encodeRouting(value), workflowId, row.routing);
            if (promoted.changes !== 1) {
              throw new Error('The workflow changed while it was being migrated.');
            }
          });
          resolve();
        }),
    });
    if (result.status !== 'ready') {
      return {
        status: 'unavailable',
        binding,
        reason: result.status === 'incompatible' ? result.diagnostic.reason : 'absent',
      };
    }

    return {
      status: 'ready',
      workflow: {
        ...binding,
        active: row.active === 1,
        revision: row.revision,
        routing: result.value,
      },
    };
  }

  public hasConsumed(workflowId: string, inputId: string): boolean {
    return this.findConsumed(workflowId, inputId) !== null;
  }

  /** The record of an input this workflow already applied, with the operation that carried it. */
  public findConsumed(
    workflowId: string,
    inputId: string,
  ): {
    readonly operation: ConversationWorkflowOperation | null;
    readonly refusalReason: string | null;
  } | null {
    const found = this.open()
      .prepare(
        `SELECT operation_id, operation_fingerprint, refusal_reason FROM consumed_inputs
          WHERE workflow_id = ? AND input_id = ?`,
      )
      .get(workflowId, inputId);

    if (!found) {
      return null;
    }
    const row = consumedOperationRowSchema.parse(found);

    return { operation: toOperation(row), refusalReason: row.refusal_reason };
  }

  /**
   * The workflow, active or finished, that already applied this input for this
   * conversation and Agent Session. Another session's workflows are never read.
   */
  public findConsumer(
    conversationId: string,
    agentSessionId: string,
    inputId: string,
  ): ConversationWorkflowInputConsumer | null {
    if (!existsSync(this.filePath)) {
      return null;
    }
    const found = this.open()
      .prepare(
        `SELECT w.workflow_id, w.active, c.operation_id, c.operation_fingerprint, c.refusal_reason
           FROM consumed_inputs c
           JOIN workflows w ON w.workflow_id = c.workflow_id
          WHERE w.conversation_id = ? AND w.agent_session_id = ? AND c.input_id = ?`,
      )
      .get(conversationId, agentSessionId, inputId);
    if (!found) {
      return null;
    }

    const row = consumerRowSchema.parse(found);

    return {
      workflowId: row.workflow_id,
      active: row.active === 1,
      operation: toOperation(row),
      refusalReason: row.refusal_reason,
    };
  }

  public listPendingApprovals(): string[] {
    return this.open()
      .prepare('SELECT workflow_id FROM pending_approvals')
      .all()
      .map((row) => workflowIdSchema.parse(row).workflow_id);
  }

  public pendingApproval(workflowId: string) {
    const row = this.open()
      .prepare(
        'SELECT operation_id, fingerprint, event FROM pending_approvals WHERE workflow_id = ?',
      )
      .get(workflowId);
    if (!row) {
      return null;
    }
    const saved = z
      .object({ operation_id: z.string(), fingerprint: z.string(), event: z.string() })
      .parse(row);
    const { reviewedCodingPlan, ...event } = approvalEventSchema.parse(JSON.parse(saved.event));
    return {
      operation: { operationId: saved.operation_id, operationFingerprint: saved.fingerprint },
      event: { ...event, ...(reviewedCodingPlan ? { reviewedCodingPlan } : {}) },
    };
  }

  public saveApproval(
    workflow: StoredConversationWorkflow,
    event: DeliveredConversationWorkflowEvent,
    operation: ConversationWorkflowOperation,
  ): void {
    const inserted = this.open()
      .prepare(
        `INSERT INTO pending_approvals (operation_id, fingerprint, workflow_id, run_id, event)
         SELECT ?, ?, workflow_id, run_id, ? FROM workflows WHERE workflow_id = ? AND revision = ? AND active = 1`,
      )
      .run(
        operation.operationId,
        operation.operationFingerprint,
        JSON.stringify(event),
        workflow.workflowId,
        workflow.revision,
      );
    if (inserted.changes !== 1) {
      throw new Error(`Workflow ${workflow.workflowId} changed before approval could be reserved.`);
    }
  }

  public hasPendingApproval(runId: string): boolean {
    return !!this.open().prepare('SELECT 1 FROM pending_approvals WHERE run_id = ?').get(runId);
  }

  /** Settles a refused approval without advancing the step it answered. */
  public refuseApproval(
    workflowId: string,
    input: ConsumedConversationWorkflowInput & { operation: ConversationWorkflowOperation },
    reason: string,
  ): void {
    inTransaction(this.open(), () => {
      if (this.deletePendingApproval(workflowId, input.operation) !== 1) {
        throw new Error(`Workflow ${workflowId} lost its approval reservation before refusal.`);
      }
      this.recordInput(workflowId, input, reason);
    });
  }

  /** Writes the new position and the input that produced it in one transaction. */
  public apply(change: {
    workflow: StoredConversationWorkflow;
    input: ConsumedConversationWorkflowInput;
    routing: ConversationWorkflowRouting;
    active: boolean;
  }): 'applied' | 'duplicate' {
    const database = this.open();
    const { workflowId } = change.workflow;

    return inTransaction(database, () => {
      if (this.hasConsumed(workflowId, change.input.inputId)) {
        return 'duplicate';
      }
      this.writeRouting(change.workflow, change.routing, change.active);
      this.recordInput(workflowId, change.input, null);

      if (change.input.operation) {
        this.deletePendingApproval(workflowId, change.input.operation);
      }

      return 'applied';
    });
  }

  private deletePendingApproval(workflowId: string, operation: ConversationWorkflowOperation) {
    return this.open()
      .prepare(
        'DELETE FROM pending_approvals WHERE workflow_id = ? AND operation_id = ? AND fingerprint = ?',
      )
      .run(workflowId, operation.operationId, operation.operationFingerprint).changes;
  }

  private recordInput(
    workflowId: string,
    input: ConsumedConversationWorkflowInput,
    refusalReason: string | null,
  ): void {
    this.open()
      .prepare(
        `INSERT INTO consumed_inputs
           (workflow_id, input_id, input_kind, applied_at, operation_id, operation_fingerprint, refusal_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        workflowId,
        input.inputId,
        input.kind,
        new Date().toISOString(),
        input.operation?.operationId ?? null,
        input.operation?.operationFingerprint ?? null,
        refusalReason,
      );
  }

  /** Rewrites an unfinished workflow's routing without consuming an input. */
  public update(workflow: StoredConversationWorkflow, routing: ConversationWorkflowRouting): void {
    this.writeRouting(workflow, routing, workflow.active);
  }

  public close(): void {
    this.database?.close();
    this.database = null;
  }

  /** Replaces the routing read at `workflow.revision`, refusing if it has since changed. */
  private writeRouting(
    workflow: StoredConversationWorkflow,
    routing: ConversationWorkflowRouting,
    active: boolean,
  ): void {
    const updated = this.open()
      .prepare(
        `UPDATE workflows SET routing = ?, active = ?, revision = revision + 1
         WHERE workflow_id = ? AND revision = ?`,
      )
      .run(encodeRouting(routing), active ? 1 : 0, workflow.workflowId, workflow.revision);
    if (updated.changes !== 1) {
      throw new Error(`Workflow ${workflow.workflowId} changed while it was being saved.`);
    }
  }

  /** Opens on first use. A failure is not cached: the next operation tries again. */
  private open(): DatabaseSync {
    if (this.database) {
      return this.database;
    }
    try {
      this.database = this.openDatabase();
    } catch (error) {
      this.logger.error('local.conversation_workflow.store.unavailable', {
        filePath: this.filePath,
        nodeVersion: process.versions.node,
        readerApplicationVersion: applicationVersion,
        error,
        preserved: true,
      });
      throw new ConversationWorkflowStoreUnavailableError(this.filePath, error);
    }

    return this.database;
  }

  private openDatabase(): DatabaseSync {
    // Loaded only when a workflow needs it, so the rest of the CLI never depends on it.
    const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    if (existsSync(this.filePath)) {
      // Read-only, so a database from a newer CLI is refused before anything can write to it.
      const probe = new Database(this.filePath, { readOnly: true });
      try {
        readLayoutVersion(probe);
      } finally {
        probe.close();
      }
    }
    const database = new Database(this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
      database.exec('PRAGMA busy_timeout = 5000');
      database.exec('PRAGMA journal_mode = WAL');
      inTransaction(database, () => {
        const version = readLayoutVersion(database);
        if (version === LAYOUT_MIGRATIONS.length) {
          return;
        }
        for (const migration of LAYOUT_MIGRATIONS.slice(version)) {
          database.exec(migration);
        }
        database.exec(`PRAGMA user_version = ${String(LAYOUT_MIGRATIONS.length)}`);
        this.logger.info('local.conversation_workflow.store.migrated', {
          filePath: this.filePath,
          fromLayoutVersion: version,
          toLayoutVersion: LAYOUT_MIGRATIONS.length,
        });
      });
    } catch (error) {
      database.close();
      throw error;
    }

    return database;
  }
}
