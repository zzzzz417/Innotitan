import { getAuthSession } from '../stores/authStore';
import {
  getAiProviderConfigs,
  markAiProviderCatalogFailed,
  markAiProviderCatalogLoading,
  replaceServerManagedAiProviderConfigs,
  SERVER_MANAGED_API_KEY_PLACEHOLDER,
  type AiProviderConfig,
} from '../stores/aiProviderConfigStore';
import { apiRequest } from './apiClient';
import { DEFAULT_AI_TOOL_LIMITS, type AiToolLimits } from './aiToolBudget';

interface TierCatalogResponse {
  revision: number;
  maxAgentSteps?: number;
  maxToolCalls?: number;
  maxToolCallsPerTool?: number;
  maxUnchangedToolCalls?: number;
  defaultTierCode?: string;
  tiers: Array<{
    code: string;
    label: string;
    description?: string;
    responseType: string;
    supportsImages: boolean;
    supportsWebSearch: boolean;
    /** Absent from older backends; treated as unknown. */
    supportsWebpImages?: boolean | null;
  }>;
}

let inFlightCatalogRequest: Promise<AiProviderConfig[]> | null = null;
let serverManagedMaxAgentSteps: number | null = null;
let serverManagedToolLimits: AiToolLimits = { ...DEFAULT_AI_TOOL_LIMITS };
let serverManagedDefaultModel: string | null = null;

function normalizeMaxAgentSteps(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 500
    ? value
    : null;
}

export function getServerManagedMaxAgentSteps(): number | null {
  return serverManagedMaxAgentSteps;
}

export function getServerManagedToolLimits(): AiToolLimits {
  return { ...serverManagedToolLimits };
}

export function getServerManagedDefaultModel(): string | null {
  return serverManagedDefaultModel;
}

function getCachedServerManagedConfigs(): AiProviderConfig[] {
  return getAiProviderConfigs().filter((config) => config.managedBy === 'server');
}

function mapTiersToConfigs(
  tiers: TierCatalogResponse['tiers'],
  now = Date.now()
): AiProviderConfig[] {
  return tiers.map((tier) => ({
    id: `preset-tier-${tier.code}`,
    name: tier.label,
    description: tier.description,
    protocol: 'openai',
    baseUrl: '/api/ai/models',
    apiKey: SERVER_MANAGED_API_KEY_PLACEHOLDER,
    model: `tier-${tier.code}`,
    supportsImages: tier.supportsImages,
    supportsWebSearch: tier.supportsWebSearch,
    supportsWebpImages:
      typeof tier.supportsWebpImages === 'boolean' ? tier.supportsWebpImages : null,
    responseType: 'openai-responses',
    managedBy: 'server' as const,
    createdAt: 0,
    updatedAt: now,
  }));
}

async function fetchServerManagedTierCatalog(): Promise<AiProviderConfig[]> {
  const session = getAuthSession();
  const catalog = await apiRequest<TierCatalogResponse>('/api/ai/tiers', {
    method: 'GET',
    // Preserve deployments that explicitly allow anonymous server-managed AI.
    anonymous: !session,
  });
  if (!catalog?.tiers || !Array.isArray(catalog.tiers)) {
    throw new Error('Failed to load AI tiers');
  }
  const now = Date.now();
  serverManagedMaxAgentSteps = normalizeMaxAgentSteps(catalog.maxAgentSteps);
  serverManagedToolLimits = {
    maxToolCalls:
      normalizeMaxAgentSteps(catalog.maxToolCalls) ?? DEFAULT_AI_TOOL_LIMITS.maxToolCalls,
    maxToolCallsPerTool:
      normalizeMaxAgentSteps(catalog.maxToolCallsPerTool) ??
      DEFAULT_AI_TOOL_LIMITS.maxToolCallsPerTool,
    maxUnchangedToolCalls:
      normalizeMaxAgentSteps(catalog.maxUnchangedToolCalls) ??
      DEFAULT_AI_TOOL_LIMITS.maxUnchangedToolCalls,
  };
  const configs = mapTiersToConfigs(catalog.tiers, now);
  // An authenticated successful empty catalog means all tiers were retired or are incomplete.
  // Replace cached choices rather than treating this as a transport failure.
  const requestedDefault = catalog.defaultTierCode?.trim();
  serverManagedDefaultModel =
    configs.find((config) => config.model === `tier-${requestedDefault}`)?.model ??
    configs.find((config) => config.model === 'tier-low')?.model ??
    configs[0]?.model ??
    null;
  replaceServerManagedAiProviderConfigs(configs);
  return configs;
}

/**
 * Refresh server-managed tier presets.
 * Every invocation requests the latest catalog from the backend.
 * On network/API failure, retain the last successful in-memory catalog when available.
 */
export async function refreshServerManagedTierCatalog(): Promise<AiProviderConfig[]> {
  markAiProviderCatalogLoading();
  if (!inFlightCatalogRequest) {
    inFlightCatalogRequest = fetchServerManagedTierCatalog()
      .catch((error) => {
        const cached = getCachedServerManagedConfigs();
        if (cached.length > 0) {
          if (import.meta.env?.DEV) {
            console.warn(
              '[aiTierCatalog] refresh failed; using in-memory server-managed tiers',
              error
            );
          }
          return cached;
        }
        markAiProviderCatalogFailed(error);
        throw error;
      })
      .finally(() => {
        inFlightCatalogRequest = null;
      });
  }

  return inFlightCatalogRequest;
}

/**
 * Resolve the server-managed config that should handle the next request after a catalog pull.
 * Prefers the previously selected tier (by id, then by model id).
 */
export function resolveServerManagedConfigAfterRefresh(
  previous: AiProviderConfig | null,
  refreshed: AiProviderConfig[]
): AiProviderConfig | null {
  if (refreshed.length === 0) return null;
  if (!previous || previous.managedBy !== 'server') {
    return refreshed[0] ?? null;
  }
  return (
    refreshed.find((config) => config.id === previous.id) ??
    refreshed.find((config) => config.model === previous.model) ??
    null
  );
}

export function __resetAiTierRuntimeConfigForTests(): void {
  serverManagedMaxAgentSteps = null;
  serverManagedToolLimits = { ...DEFAULT_AI_TOOL_LIMITS };
  serverManagedDefaultModel = null;
}
