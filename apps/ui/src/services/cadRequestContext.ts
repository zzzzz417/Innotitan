import { APP_VERSION } from '../constants/appInfo';
import { getAuthSession } from '../stores/authStore';
import { getCadApiBaseUrl } from './cadApiConfig';
import { getOrCreateAiUsageDid } from './deviceIdentity';
import { isDesktopRuntime } from '../platform/desktopAuth';

export type CadClient = 'web' | 'desktop';

export interface CadRequestCommonQuery {
  uid?: string;
  did: string;
  client: CadClient;
  clientVersion: string;
}

type QueryValue = string | number | boolean | null | undefined;

function getCadClient(): CadClient {
  return isDesktopRuntime() ? 'desktop' : 'web';
}

export function getCadRequestCommonQuery(): CadRequestCommonQuery {
  const session = getAuthSession();
  return {
    ...(session ? { uid: session.user.userId } : {}),
    did: getOrCreateAiUsageDid(),
    client: getCadClient(),
    clientVersion: APP_VERSION,
  };
}

export function buildCadRequestUrl(
  input: string | URL,
  query?: Record<string, QueryValue>
): string {
  const raw = input instanceof URL ? input.toString() : input;
  const base = `${getCadApiBaseUrl().replace(/\/+$/, '')}/`;
  const url = new URL(raw, base);

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  for (const [key, value] of Object.entries(getCadRequestCommonQuery())) {
    url.searchParams.set(key, String(value));
  }

  return url.toString();
}

export function addCadRequestContextToFetchInput(
  input: Parameters<typeof fetch>[0]
): Parameters<typeof fetch>[0] {
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return new Request(buildCadRequestUrl(input.url), input);
  }
  return buildCadRequestUrl(input instanceof URL ? input : String(input));
}
