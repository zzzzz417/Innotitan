let cachedCadApiBaseUrl: string | null = null;

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, '');
}

export function getCadApiBaseUrl(): string {
  if (cachedCadApiBaseUrl !== null) return cachedCadApiBaseUrl;

  cachedCadApiBaseUrl = trimTrailingSlash(
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  return cachedCadApiBaseUrl;
}

export function isCadApiConfigured(): boolean {
  return Boolean(getCadApiBaseUrl());
}

export function __resetCadApiConfigForTests(): void {
  cachedCadApiBaseUrl = null;
}

export function __setCadApiBaseUrlForTests(baseUrl: string): void {
  cachedCadApiBaseUrl = trimTrailingSlash(baseUrl);
}
