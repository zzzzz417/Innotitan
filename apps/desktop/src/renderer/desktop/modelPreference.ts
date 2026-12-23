// 用户上次选的模型：新对话先用它，没选过就用默认模型。已有的对话各自记着自己的模型。

import { useSyncExternalStore } from 'react';
import { getServerManagedDefaultModel } from '@ui/services/aiTierCatalog';
import { getUsableAiProviderConfigForModel, selectAiProviderConfig } from '@ui/stores/aiProviderConfigStore';

const STORAGE_KEY = 'innotitan.model';
const listeners = new Set<() => void>();

/** 界面里的模型值（`tier-<模型 ID>`）；没选过是 null。 */
export function preferredModel(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}

/** `null` 表示改回跟随默认模型。 */
export function setPreferredModel(model: string | null): void {
  if (model) localStorage.setItem(STORAGE_KEY, model);
  else localStorage.removeItem(STORAGE_KEY);
  // 同时更新共享的选中项，useAiAgent 等订阅它的地方跟着刷新。
  const config = getUsableAiProviderConfigForModel(model ?? getServerManagedDefaultModel() ?? '');
  if (config) selectAiProviderConfig(config.id);
  for (const listener of listeners) listener();
}

export function usePreferredModel(): string | null {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, preferredModel);
}

/** 新对话用的模型。上次选的已经不在列表里时用默认的。 */
export function defaultModel(): string | null {
  const preferred = preferredModel();
  return preferred && getUsableAiProviderConfigForModel(preferred) ? preferred : getServerManagedDefaultModel();
}
