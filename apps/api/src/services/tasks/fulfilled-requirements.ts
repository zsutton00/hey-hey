import type { Prisma } from '@prisma/client';
import type {
  FulfilledRequirementsResponseDto,
  UnreadableFeatureRequirements,
} from '@hey-hey/contracts/api/models';
import type { PrismaService } from 'src/prisma/prisma.service';
import { restrictTaskWhere } from 'src/read-restriction/read-policy';
import {
  collectRequirementCitationIds,
  findArchivedEntityIds,
  omitArchivedCitations,
} from '../entity-context/archived-entity-filter';
import { inspectFeatureRequirementsSection } from './feature-requirements-reader';
import { WORK_ITEM_TYPE_KEYS } from './work-item-type-keys';

const REQUIREMENTS_KEY = 'requirements';

const CITING_FEATURE_SELECT = {
  id: true,
  name: true,
  sections: {
    where: { key: REQUIREMENTS_KEY },
    select: { materializedMarkdown: true },
  },
} satisfies Prisma.TaskSelect;

type CitingFeatureRow = Prisma.TaskGetPayload<{
  select: typeof CITING_FEATURE_SELECT;
}>;

interface FulfilledRequirementsParams {
  organizationId: string;
  projectId: string;
  workItemId: string;
}

/**
 * Query for live Features whose requirements mention the work item. The text
 * match only narrows candidates; `fulfilledRequirementsFromFeatures` decides.
 * The records are read directly because citation graph edges carry neither the
 * slot nor the record, and may be missing for older Features.
 */
function citingFeaturesQuery(params: FulfilledRequirementsParams) {
  return {
    where: restrictTaskWhere({
      organizationId: params.organizationId,
      projectId: params.projectId,
      type: WORK_ITEM_TYPE_KEYS.Feature,
      archivedAt: null,
      status: { not: 'ARCHIVED' },
      sections: {
        some: {
          key: REQUIREMENTS_KEY,
          materializedMarkdown: { contains: params.workItemId },
        },
      },
    }),
    select: CITING_FEATURE_SELECT,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  } satisfies Prisma.TaskFindManyArgs;
}

/**
 * The requirement records whose fulfilledBy slot names the work item, in the
 * order of the Features and their records. A Feature whose section cannot be
 * read is listed with the reason and does not block the others.
 */
function fulfilledRequirementsFromFeatures(
  features: readonly CitingFeatureRow[],
  workItemId: string,
): FulfilledRequirementsResponseDto {
  const requirements: FulfilledRequirementsResponseDto['requirements'] = [];
  const unreadableFeatures: UnreadableFeatureRequirements[] = [];

  for (const feature of features) {
    const read = inspectFeatureRequirementsSection(
      feature.sections[0]?.materializedMarkdown,
    );

    if (read.state === 'malformed') {
      unreadableFeatures.push({
        featureId: feature.id,
        featureName: feature.name,
        reason: `${read.error.code}: ${read.error.message}`,
      });
      continue;
    }

    for (const requirement of read.section?.records ?? []) {
      const namesWorkItem = requirement.fulfilledBy.some(
        (citation) => citation.entityId === workItemId,
      );
      if (namesWorkItem) {
        requirements.push({
          featureId: feature.id,
          featureName: feature.name,
          requirement,
        });
      }
    }
  }

  return { requirements, unreadableFeatures };
}

/**
 * Every current Feature requirement in the project whose fulfilledBy slot names
 * the work item, without citations to archived items.
 */
export async function readFulfilledRequirements(
  prisma: PrismaService,
  params: FulfilledRequirementsParams,
): Promise<FulfilledRequirementsResponseDto> {
  const features = await prisma.db.task.findMany(citingFeaturesQuery(params));
  const { requirements, unreadableFeatures } =
    fulfilledRequirementsFromFeatures(features, params.workItemId);

  const archivedIds = await findArchivedEntityIds(
    prisma,
    collectRequirementCitationIds({
      records: requirements.map((row) => row.requirement),
    }),
  );

  return {
    requirements: requirements.flatMap((row) =>
      omitArchivedCitations(
        { records: [row.requirement] },
        archivedIds,
      ).records.map((requirement) => ({ ...row, requirement })),
    ),
    unreadableFeatures,
  };
}
