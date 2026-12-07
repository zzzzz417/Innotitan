import { useMemo } from 'react';
import { useAiProviderConfigs, type AiProviderProtocol } from '../stores/aiProviderConfigStore';
import { refreshServerManagedTierCatalog } from '../services/aiTierCatalog';
import { getVisionSupportForModelId } from '../utils/aiMessages';
import type { VisionSupport } from '../types/aiChat';

export interface ModelInfo {
  id: string;
  configId: string;
  display_name: string;
  description?: string;
  provider: AiProviderProtocol;
  providerName: string;
  model: string;
  visionSupport: VisionSupport;
}

export interface GroupedModels {
  anthropic: ModelInfo[];
  openai: ModelInfo[];
  gemini: ModelInfo[];
}

export interface UseModelsReturn {
  models: ModelInfo[];
  groupedByProvider: GroupedModels;
  isLoading: boolean;
  error: string | null;
  fromCache: boolean;
  cacheAgeMinutes: number | null;
  refreshModels: () => Promise<void>;
}

export function useModels(availableProviders: string[]): UseModelsReturn {
  void availableProviders;
  const { configs, catalogStatus, catalogError } = useAiProviderConfigs();

  const models = useMemo(
    () =>
      configs.map((config) => ({
        id: config.model,
        configId: config.id,
        display_name:
          config.managedBy === 'server' ? config.name : `${config.name} / ${config.model}`,
        description: config.description,
        provider: config.protocol,
        providerName: config.name,
        model: config.model,
        visionSupport:
          typeof config.supportsImages === 'boolean'
            ? config.supportsImages
              ? 'yes'
              : 'no'
            : getVisionSupportForModelId(config.model),
      })),
    [configs]
  );

  const groupedByProvider = useMemo<GroupedModels>(
    () => ({
      anthropic: models.filter((model) => model.provider === 'anthropic'),
      openai: models.filter((model) => model.provider === 'openai'),
      gemini: models.filter((model) => model.provider === 'gemini'),
    }),
    [models]
  );

  return {
    models,
    groupedByProvider,
    isLoading: catalogStatus === 'loading' && models.length === 0,
    error: catalogStatus === 'error' ? catalogError : null,
    fromCache: false,
    cacheAgeMinutes: null,
    refreshModels: async () => {
      await refreshServerManagedTierCatalog();
    },
  };
}
