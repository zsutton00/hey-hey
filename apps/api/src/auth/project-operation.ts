import { BadRequestException, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { ProjectCapability } from './role-permissions';
import type {
  ProjectResource,
  ProjectResourceAccessService,
} from './services/project-resource-access.service';

export const PROJECT_OPERATION_KEY = 'project-operation';

/** An item whose stored owner decides which project an operation changes. */
export type ProjectRef = { resource: ProjectResource; id: string };

export type ProjectRefSource = (
  request: Request,
  resources: ProjectResourceAccessService,
) => ProjectRef[] | Promise<ProjectRef[]>;

/** Why an operation needs no contributor role. */
export type NotProjectChangeReason =
  /** Returns data, whatever its HTTP method. */
  | 'read'
  /** Changes only what the caller sees for themselves. */
  | 'personalState'
  /** Changes the caller's own account or computers. */
  | 'accountAction'
  /** Changes an organization; organization roles decide. */
  | 'organizationAction'
  /** Platform administration, with its own guard. */
  | 'platformAdmin'
  /** Touches nothing a project stores, such as usage events or a bug report. */
  | 'noProjectData'
  /** The project is only known inside the handler, which checks the role. */
  | 'checkedInHandler';

export type ProjectChangeRule = {
  kind: 'projectChange';
  capability: ProjectCapability;
  /** Where the project comes from. The `:projectId` in the address when absent. */
  in?: readonly ProjectRefSource[];
  /** Requests to this operation that only read. */
  readWhen?: (request: Request) => boolean;
};

export type ProjectOperationRule =
  | ProjectChangeRule
  | { kind: 'notProjectChange'; reason: NotProjectChangeReason };

/**
 * Every operation that is not a GET changes the project in its address, and
 * needs a contributor role there, unless it is marked with one of these two.
 * A marker on a controller covers its operations; one on a method wins.
 */
export const NotProjectChange = (reason: NotProjectChangeReason) =>
  SetMetadata<string, ProjectOperationRule>(PROJECT_OPERATION_KEY, {
    kind: 'notProjectChange',
    reason,
  });

export const ProjectChange = (rule: Partial<Omit<ProjectChangeRule, 'kind'>>) =>
  SetMetadata<string, ProjectOperationRule>(PROJECT_OPERATION_KEY, {
    capability: 'changeProjectContent',
    ...rule,
    kind: 'projectChange',
  });

export function fromParam(
  resource: ProjectResource,
  name: string,
): ProjectRefSource {
  return (request) => toRef(resource, name, request.params[name]);
}

export function fromBody(
  resource: ProjectResource,
  field: string,
): ProjectRefSource {
  return (request) => toRef(resource, field, bodyOf(request)[field]);
}

export function fromHeader(
  resource: ProjectResource,
  name: string,
): ProjectRefSource {
  return (request) => toRef(resource, name, request.headers[name]);
}

/** The first source that names something, for creates with a fallback owner. */
export function firstNamed(...sources: ProjectRefSource[]): ProjectRefSource {
  return async (request, resources) => {
    for (const source of sources) {
      const refs = await source(request, resources);
      if (refs.length > 0) {
        return refs;
      }
    }
    return [];
  };
}

export function bodyOf(request: Request): Record<string, unknown> {
  const body: unknown = request.body;
  return isRecord(body) ? body : {};
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Guards run before the body is validated, so a value that is not a plain id
 * is refused here rather than reaching a database filter.
 */
export function toRef(
  resource: ProjectResource,
  name: string,
  value: unknown,
): ProjectRef[] {
  if (value === undefined || value === null || value === '') {
    return [];
  }
  if (typeof value !== 'string') {
    throw new BadRequestException(`"${name}" must be a string`);
  }
  return [{ resource, id: value }];
}
