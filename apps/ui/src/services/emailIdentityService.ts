import { apiPost } from './apiClient';

export const EMAIL_IDENTITY_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function normalizeEmailIdentity(value: string): string {
  return value.trim().toLowerCase();
}

export function isEmailIdentity(value: string): boolean {
  const normalized = normalizeEmailIdentity(value);
  return normalized.length <= 254 && EMAIL_IDENTITY_PATTERN.test(normalized);
}

export function sendEmailIdentityCode(value: string): Promise<void> {
  return apiPost<void>('/api/sso/identities/verify', {
    type: 'email',
    value: normalizeEmailIdentity(value),
  });
}

export function bindEmailIdentity(value: string, code: string): Promise<void> {
  return apiPost<void>('/api/sso/identities/bind', {
    type: 'email',
    value: normalizeEmailIdentity(value),
    code: code.trim(),
  });
}
