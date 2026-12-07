import { useMemo, useSyncExternalStore } from 'react';

export type AiProviderProtocol = 'openai' | 'anthropic' | 'gemini';
export const SERVER_MANAGED_API_KEY_PLACEHOLDER = '__server_managed__';

export interface AiProviderConfig {
  id: string;
  name: string;
  description?: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  supportsImages?: boolean;
  supportsWebSearch?: boolean;
  /** False only when the backend proved WebP image input is rejected; null means unknown. */
  supportsWebpImages?: boolean | null;
  responseType?: string;
  managedBy: 'server';
  createdAt: number;
  updatedAt: number;
}

export type AiProviderCatalogStatus = 'loading' | 'ready' | 'error';

export interface AiProviderConfigSnapshot {
  configs: AiProviderConfig[];
  selectedConfigId: string | null;
  catalogStatus: AiProviderCatalogStatus;
  catalogError: string | null;
}

const LEGACY_CONFIGS_STORAGE_KEY = 'ai_studio_provider_configs';
const SELECTED_STORAGE_KEY = 'ai_studio_selected_provider_config';

function dedupeConfigs(configs: AiProviderConfig[]): AiProviderConfig[] {
  const byId = new Map<string, AiProviderConfig>();
  for (const config of configs) {
    if (config.managedBy === 'server' && config.id.startsWith('preset-tier-')) {
      byId.set(config.id, { ...config, apiKey: SERVER_MANAGED_API_KEY_PLACEHOLDER });
    }
  }
  return [...byId.values()];
}

function resolveSelectedId(configs: AiProviderConfig[], selected: string | null): string | null {
  return configs.some((config) => config.id === selected) ? selected : (configs[0]?.id ?? null);
}

function initialSnapshot(): AiProviderConfigSnapshot {
  // Remove obsolete custom provider records, including locally stored API keys.
  localStorage.removeItem(LEGACY_CONFIGS_STORAGE_KEY);
  return {
    configs: [],
    // Keep the preferred tier id until the cold-start catalog can validate it.
    selectedConfigId: localStorage.getItem(SELECTED_STORAGE_KEY),
    catalogStatus: 'loading',
    catalogError: null,
  };
}

let snapshot = initialSnapshot();
const listeners = new Set<() => void>();

function publish(configs: AiProviderConfig[], selectedConfigId: string | null): void {
  const normalized = dedupeConfigs(configs);
  const selected = resolveSelectedId(normalized, selectedConfigId);
  if (selected) localStorage.setItem(SELECTED_STORAGE_KEY, selected);
  else localStorage.removeItem(SELECTED_STORAGE_KEY);
  snapshot = {
    configs: normalized,
    selectedConfigId: selected,
    catalogStatus: 'ready',
    catalogError: null,
  };
  listeners.forEach((listener) => listener());
}

export function markAiProviderCatalogLoading(): void {
  if (snapshot.configs.length > 0 || snapshot.catalogStatus === 'loading') return;
  snapshot = { ...snapshot, catalogStatus: 'loading', catalogError: null };
  listeners.forEach((listener) => listener());
}

export function markAiProviderCatalogFailed(error: unknown): void {
  if (snapshot.configs.length > 0) return;
  snapshot = {
    ...snapshot,
    catalogStatus: 'error',
    catalogError: error instanceof Error ? error.message : String(error),
  };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): AiProviderConfigSnapshot {
  return snapshot;
}

export function isServerManagedAiProviderConfig(
  config: Pick<AiProviderConfig, 'managedBy'>
): boolean {
  return config.managedBy === 'server';
}

export function getAiProviderConfigs(): AiProviderConfig[] {
  return snapshot.configs;
}

export function replaceServerManagedAiProviderConfigs(configs: AiProviderConfig[]): void {
  publish(configs, snapshot.selectedConfigId);
}

export function getSelectedAiProviderConfig(): AiProviderConfig | null {
  return snapshot.configs.find((config) => config.id === snapshot.selectedConfigId) ?? null;
}

export function getUsableAiProviderConfigs(): AiProviderConfig[] {
  return snapshot.configs;
}

export function getSelectedUsableAiProviderConfig(): AiProviderConfig | null {
  return getSelectedAiProviderConfig();
}

export function getUsableAiProviderConfigForModel(model: string): AiProviderConfig | null {
  return snapshot.configs.find((config) => config.model === model) ?? null;
}

export function selectAiProviderConfig(id: string): void {
  if (snapshot.configs.some((config) => config.id === id)) {
    publish(snapshot.configs, id);
  }
}

export function useAiProviderConfigs(): AiProviderConfigSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useAvailableAiProviderProtocols(): AiProviderProtocol[] {
  const { configs } = useAiProviderConfigs();
  return useMemo(() => Array.from(new Set(configs.map((config) => config.protocol))), [configs]);
}

export function useHasAiProviderConfig(): boolean {
  return useAiProviderConfigs().configs.length > 0;
}

export function clearAiProviderConfigsForTesting(): void {
  localStorage.removeItem(LEGACY_CONFIGS_STORAGE_KEY);
  localStorage.removeItem(SELECTED_STORAGE_KEY);
  snapshot = initialSnapshot();
  listeners.forEach((listener) => listener());
}

export function __reloadAiProviderConfigsForTests(): void {
  snapshot = initialSnapshot();
  listeners.forEach((listener) => listener());
}
