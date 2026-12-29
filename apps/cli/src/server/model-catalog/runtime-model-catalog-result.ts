import {
  getCapabilityCatalogLoadState,
  type CapabilityCatalogRow,
} from '../../shared/runtime/components/AgentSession/capabilityCatalog';
import {
  AgentProviderId,
  type CliReadRuntimeModelCatalogProvider,
  type CliReadRuntimeModelCatalogResult,
} from '@hey-hey/contracts/agent-bridge';
import type { ServerLogger } from '../logger';

const PROVIDER_IDS: readonly string[] = Object.values(AgentProviderId);

const isProvider = (value: string): value is AgentProviderId => PROVIDER_IDS.includes(value);

const toProvider = (
  row: CapabilityCatalogRow,
  logger: ServerLogger,
): CliReadRuntimeModelCatalogProvider | null => {
  const provider: string = row.provider;
  if (!isProvider(provider)) {
    logger.warn('runtime_model_catalog.provider.dropped', {
      provider,
      reason: 'the model catalog read does not carry this provider',
    });
    return null;
  }
  return {
    provider,
    models: row.models.map((model) => ({
      id: model.id,
      label: model.label,
      efforts: [...model.efforts],
      ...(model.serviceTiers ? { serviceTiers: [...model.serviceTiers] } : {}),
      ...(model.opencodeModelRef ? { opencodeModelRef: { ...model.opencodeModelRef } } : {}),
    })),
    ...(row.notice === undefined ? {} : { notice: row.notice }),
  };
};

/**
 * The catalog this process built from what each installed provider reported,
 * as the wire result. A provider the wire cannot carry is left out
 * and logged, not a reason to answer nothing. Throws only when no catalog is
 * installed: a read never answers with a built-in stand-in.
 */
export const readRuntimeModelCatalogResult = (
  logger: ServerLogger,
): CliReadRuntimeModelCatalogResult => {
  const state = getCapabilityCatalogLoadState(null);
  if (state.status !== 'ready') {
    throw new Error('The model catalog is not ready.');
  }
  return {
    providers: state.catalog.flatMap((row) => {
      const provider = toProvider(row, logger);
      return provider ? [provider] : [];
    }),
  };
};
