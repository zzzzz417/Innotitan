import { apiGet, apiRequest } from './apiClient';
import { buildPromptAssistSignatureHeaders } from './promptAssistSignature';

export type PromptAssistMode = 'lucky' | 'optimize';
export type PromptAssistLocale = 'zh-CN' | 'en';

export interface PromptAssistQuota {
  limit: number;
  used: number;
  remaining: number;
}

export interface PromptAssistStatus {
  enabled: boolean;
  quota: Record<PromptAssistMode, PromptAssistQuota>;
}

export interface PromptAssistResult {
  mode: PromptAssistMode;
  prompt: string;
  quota: PromptAssistQuota;
}

/** Business code returned when the user's daily quota for a mode is used up. */
export const PROMPT_ASSIST_QUOTA_EXHAUSTED_CODE = 42901;

export function getPromptAssistStatus(): Promise<PromptAssistStatus> {
  return apiGet<PromptAssistStatus>('/api/ai/prompt-assist');
}

export function requestPromptAssist(input: {
  mode: PromptAssistMode;
  prompt?: string;
  locale: PromptAssistLocale;
  signal?: AbortSignal;
}): Promise<PromptAssistResult> {
  const prompt = input.mode === 'optimize' ? (input.prompt ?? '').trim() : '';
  const body =
    input.mode === 'optimize'
      ? { mode: input.mode, prompt, locale: input.locale }
      : { mode: input.mode, locale: input.locale };
  return apiRequest<PromptAssistResult>('/api/ai/prompt-assist', {
    method: 'POST',
    body,
    signal: input.signal,
    signRequest: (accessToken) =>
      buildPromptAssistSignatureHeaders(accessToken, {
        mode: input.mode,
        prompt,
        locale: input.locale,
      }),
  });
}
