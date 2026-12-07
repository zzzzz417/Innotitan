import { getPreferredDefaultModel } from '../utils/aiModels';

const MODEL_STORAGE_KEY = 'openscad_studio_ai_model';
const LEGACY_API_KEY_STORAGE_KEYS = [
  'openscad_studio_anthropic_api_key',
  'openscad_studio_openai_api_key',
] as const;

// User-managed model credentials are no longer supported. Remove secrets left by older builds.
for (const key of LEGACY_API_KEY_STORAGE_KEYS) {
  localStorage.removeItem(key);
}

export type AiProvider = 'anthropic' | 'openai';

export function getStoredModel(): string {
  return localStorage.getItem(MODEL_STORAGE_KEY) || getPreferredDefaultModel(['anthropic']);
}

export function setStoredModel(model: string): void {
  localStorage.setItem(MODEL_STORAGE_KEY, model);
}

export function getProviderFromModel(modelId: string): AiProvider {
  if (
    modelId.startsWith('gpt') ||
    modelId.startsWith('o1') ||
    modelId.startsWith('o3') ||
    modelId.startsWith('chatgpt')
  ) {
    return 'openai';
  }
  return 'anthropic';
}
