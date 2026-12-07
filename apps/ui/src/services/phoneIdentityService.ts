import { apiPost } from './apiClient';

export const E164_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/u;

export function normalizeE164Phone(value: string): string {
  return value.trim();
}

export function isE164Phone(value: string): boolean {
  return E164_PHONE_PATTERN.test(normalizeE164Phone(value));
}

export function sendPhoneIdentityCode(value: string): Promise<void> {
  return apiPost<void>('/api/sso/identities/verify', {
    type: 'phone',
    value: normalizeE164Phone(value),
  });
}

export function bindPhoneIdentity(value: string, code: string): Promise<void> {
  return apiPost<void>('/api/sso/identities/bind', {
    type: 'phone',
    value: normalizeE164Phone(value),
    code: code.trim(),
  });
}
