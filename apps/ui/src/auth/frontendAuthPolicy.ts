/**
 * Frontend login-gate policy.
 *
 * Vite variables are build-time configuration. Authentication remains enabled
 * by default so a missing or misspelled deployment value fails closed.
 */
export function resolveFrontendAuthRequired(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0';
}

export function isFrontendAuthRequired(): boolean {
  return resolveFrontendAuthRequired(import.meta.env?.VITE_REQUIRE_AUTH);
}

export { isPublicCommunityPathname } from './communityPathname';
