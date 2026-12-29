import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installCapabilityCatalog,
  resetCapabilityCatalogForTests,
} from '../../shared/runtime/components/AgentSession/capabilityCatalog';
import { StructuredServerLogger } from '../logger';
import { readRuntimeModelCatalogResult } from './runtime-model-catalog-result';

const logger = new StructuredServerLogger({
  minLevel: 'debug',
  writeLine: () => undefined,
  sink: { append: () => undefined },
});

describe('readRuntimeModelCatalogResult', () => {
  afterEach(() => {
    resetCapabilityCatalogForTests();
  });

  it('fails instead of answering when no catalog is installed', () => {
    expect(() => readRuntimeModelCatalogResult(logger)).toThrow('The model catalog is not ready.');
  });

  it('returns the installed catalog, including a zero-model notice, unchanged', () => {
    installCapabilityCatalog([
      {
        provider: 'opencode',
        models: [
          {
            id: 'anthropic/claude',
            label: 'Claude',
            efforts: ['default'],
            opencodeModelRef: { providerID: 'anthropic', modelID: 'claude' },
          },
        ],
      },
      {
        provider: 'codex',
        models: [
          { id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'high'], serviceTiers: ['priority'] },
        ],
      },
      { provider: 'claude', models: [], notice: 'Claude Code reported zero models.' },
    ]);

    expect(readRuntimeModelCatalogResult(logger)).toEqual({
      providers: [
        {
          provider: 'opencode',
          models: [
            {
              id: 'anthropic/claude',
              label: 'Claude',
              efforts: ['default'],
              opencodeModelRef: { providerID: 'anthropic', modelID: 'claude' },
            },
          ],
        },
        {
          provider: 'codex',
          models: [
            { id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'high'], serviceTiers: ['priority'] },
          ],
        },
        { provider: 'claude', models: [], notice: 'Claude Code reported zero models.' },
      ],
    });
  });

  it('carries every effort a model reports, including ones the CLI has never listed', () => {
    const warn = vi.spyOn(logger, 'warn');
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'zzz-new'];
    installCapabilityCatalog([
      { provider: 'codex', models: [{ id: 'gpt-6-astra', label: 'GPT 6 Astra', efforts }] },
    ]);

    const result = readRuntimeModelCatalogResult(logger);

    expect(result.providers[0]?.models[0]?.efforts).toEqual(efforts);
    expect(warn).not.toHaveBeenCalled();
  });
});
