import { type ErrorObject, type ValidateFunction } from 'ajv';
import Ajv from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

import type { SubmissionToolCorrectableFinding, SubmissionToolDeclaration } from './types';

const submissionToolArgsAjv = new Ajv({
  allErrors: true,
  strict: false,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
  verbose: true,
});
addFormats(submissionToolArgsAjv);

const submissionToolArgValidators = new WeakMap<object, ValidateFunction>();

const appendJsonPointerSegment = (pointer: string, segment: string): string => {
  const escapedSegment = segment.replace(/~/g, '~0').replace(/\//g, '~1');
  return `${pointer}/${escapedSegment}`;
};

const isSchemaObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MAX_EXPECTED_DEPTH = 3;

/**
 * Render the value or object shape a schema determines, or null when the
 * schema does not pin one down concretely enough to state.
 */
const describeExpectedSchemaValue = (schema: unknown, depth = 0): string | null => {
  if (!isSchemaObject(schema) || depth > MAX_EXPECTED_DEPTH) return null;
  if ('const' in schema) return JSON.stringify(schema['const']);
  const enumValues = schema['enum'];
  if (Array.isArray(enumValues)) {
    return enumValues.length === 1
      ? JSON.stringify(enumValues[0])
      : `one of ${enumValues.map((value) => JSON.stringify(value)).join(', ')}`;
  }
  const branches = schema['oneOf'] ?? schema['anyOf'];
  if (Array.isArray(branches)) {
    const described = branches.map((branch) => describeExpectedSchemaValue(branch, depth + 1));
    if (described.some((value) => value === null)) return null;
    return described.length === 1 ? described[0]! : `one of ${described.join(' | ')}`;
  }
  const properties = schema['properties'];
  const required = schema['required'];
  if (schema['type'] === 'object' || isSchemaObject(properties)) {
    if (!Array.isArray(required) || !isSchemaObject(properties)) return 'an object';
    const entries = required.map((key) => {
      const value = describeExpectedSchemaValue(properties[String(key)], depth + 1);
      return `${JSON.stringify(key)}: ${value ?? 'any value'}`;
    });
    return entries.length ? `{ ${entries.join(', ')} }` : 'an object';
  }
  const type = schema['type'];
  if (typeof type === 'string') {
    const format = typeof schema['format'] === 'string' ? ` (${schema['format']})` : '';
    return `a ${type}${format}`;
  }
  return null;
};

const withExpected = (field: string, expected: string | null): string =>
  expected
    ? `Set ${field} to ${expected}, then retry.`
    : `Correct ${field} to satisfy the tool input schema, then retry.`;

const schemaFinding = (
  issue: ErrorObject,
): SubmissionToolCorrectableFinding & { field: string } => {
  let field = issue.instancePath;
  if (issue.keyword === 'additionalProperties') {
    const additionalProperty = issue.params['additionalProperty'];
    if (typeof additionalProperty === 'string') {
      field = appendJsonPointerSegment(field, additionalProperty);
    }
    return {
      field: field || '/',
      code: issue.keyword,
      reason: issue.message ?? 'must not contain additional properties',
      correction: `Remove the unexpected property at ${field || '/'} and retry.`,
    };
  }
  let expected: string | null = null;
  if (issue.keyword === 'required') {
    const missingProperty = issue.params['missingProperty'];
    if (typeof missingProperty === 'string') {
      field = appendJsonPointerSegment(field, missingProperty);
      const properties = isSchemaObject(issue.parentSchema)
        ? issue.parentSchema['properties']
        : undefined;
      if (isSchemaObject(properties)) {
        expected = describeExpectedSchemaValue(properties[missingProperty]);
      }
    }
  } else if (issue.keyword !== 'additionalProperties') {
    expected = describeExpectedSchemaValue(issue.parentSchema);
  }
  field ||= '/';
  return {
    field,
    code: issue.keyword,
    reason: issue.message ?? 'is invalid',
    correction: withExpected(field, expected),
  };
};

/** The correctable findings for arguments that miss a tool's schema, or null when they match it. */
export const validateToolArgs = (
  tool: Pick<SubmissionToolDeclaration, 'inputSchema' | 'correctArgumentFinding'>,
  args: Record<string, unknown>,
): ReadonlyArray<SubmissionToolCorrectableFinding> | null => {
  const schema = tool.inputSchema;
  let validate = submissionToolArgValidators.get(schema);
  if (!validate) {
    validate = submissionToolArgsAjv.compile(schema);
    submissionToolArgValidators.set(schema, validate);
  }
  if (validate(args)) return null;
  const findings = (validate.errors ?? []).map(schemaFinding);
  if (!tool.correctArgumentFinding) return findings;
  return findings.map((finding) => {
    const corrected = tool.correctArgumentFinding!(finding, args);
    return { ...corrected, field: finding.field };
  });
};
