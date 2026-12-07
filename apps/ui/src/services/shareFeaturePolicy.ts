/**
 * Sharing is build-time opt-in in every environment.
 */
export function resolveShareFeatureEnabled(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}
