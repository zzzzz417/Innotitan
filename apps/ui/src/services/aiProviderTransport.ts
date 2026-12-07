import { getCadApiBaseUrl } from './cadApiConfig';
import { getAuthSession } from '../stores/authStore';
import { terminateAuthSession } from '../auth/authTermination';
import type { AiProviderConfig } from '../stores/aiProviderConfigStore';
import { refreshSessionTokens } from './apiClient';
import { buildAiUsageHeaders, type AiUsageContext } from './aiUsageService';
import { notifyAuthRequired } from './authEvents';
import { notifyBillingRequired } from './billingEvents';
import { addCadRequestContextToFetchInput } from './cadRequestContext';
import { AuthErrorCode, type ApiEnvelope } from '../types/auth';
import { readAnonymousRoutingToken, rememberAnonymousRoutingToken } from './anonymousRoutingToken';

const AI_TURN_ID_HEADER = 'x-cad-ai-turn-id';
const AI_ROUTE_AFFINITY_HEADER = 'x-cad-ai-route-affinity';
const AI_FALLBACK_RESPONSE_HEADER = 'x-innocad-ai-fallback';
const STREAMED_FALLBACK_COMMENT = /^: ?x-innocad-ai-fallback\s*$/m;
const FALLBACK_AFFINITY_TTL_MS = 60 * 60 * 1000;
const MAX_FALLBACK_AFFINITIES = 1000;
const fallbackAffinityByTurnId = new Map<string, number>();
/** Reserved CAD request-body field for per-turn context sent to the backend proxy. */
export const CAD_DYNAMIC_CONTEXT_BODY_FIELD = 'x-cad-dynamic-context' as const;

function requestWithFallbackAffinity(init?: RequestInit): {
  init: RequestInit | undefined;
  turnId: string | null;
} {
  const headers = new Headers(init?.headers);
  const turnId = headers.get(AI_TURN_ID_HEADER)?.trim() || null;
  if (!turnId) return { init, turnId: null };

  const expiresAt = fallbackAffinityByTurnId.get(turnId);
  if (expiresAt === undefined) return { init, turnId };
  if (expiresAt <= Date.now()) {
    fallbackAffinityByTurnId.delete(turnId);
    return { init, turnId };
  }

  headers.set(AI_ROUTE_AFFINITY_HEADER, 'fallback');
  return { init: { ...init, headers }, turnId };
}

function rememberFallbackAffinity(response: Response, turnId: string | null): void {
  if (
    !turnId ||
    !response.ok ||
    response.headers?.get(AI_FALLBACK_RESPONSE_HEADER)?.toLowerCase() !== 'true'
  ) {
    return;
  }
  markFallbackAffinity(turnId);
}

/**
 * A stream the backend kept alive with comments sent its headers before it knew which route
 * would answer, so a fallback is announced as a `: x-innocad-ai-fallback` comment instead. It
 * always precedes the first event; stop looking once one arrives.
 */
function watchStreamedFallbackAffinity(response: Response, turnId: string | null): Response {
  if (
    !turnId ||
    !response.ok ||
    !response.body ||
    response.headers?.get(AI_FALLBACK_RESPONSE_HEADER)?.toLowerCase() === 'true' ||
    !response.headers?.get('content-type')?.toLowerCase().includes('text/event-stream')
  ) {
    return response;
  }
  const decoder = new TextDecoder();
  let lead = '';
  let watching = true;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (watching) {
          lead += decoder.decode(chunk, { stream: true });
          const firstEvent = lead.search(/^(?:data|event):/m);
          const leading = firstEvent === -1 ? lead : lead.slice(0, firstEvent);
          if (STREAMED_FALLBACK_COMMENT.test(leading)) {
            markFallbackAffinity(turnId);
            watching = false;
          } else if (firstEvent !== -1) {
            watching = false;
          }
          if (!watching) lead = '';
        }
        controller.enqueue(chunk);
      },
    })
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function markFallbackAffinity(turnId: string): void {
  const now = Date.now();
  for (const [candidateTurnId, expiresAt] of fallbackAffinityByTurnId) {
    if (expiresAt <= now) fallbackAffinityByTurnId.delete(candidateTurnId);
  }
  while (fallbackAffinityByTurnId.size >= MAX_FALLBACK_AFFINITIES) {
    const oldestTurnId = fallbackAffinityByTurnId.keys().next().value;
    if (typeof oldestTurnId !== 'string') break;
    fallbackAffinityByTurnId.delete(oldestTurnId);
  }
  fallbackAffinityByTurnId.set(turnId, now + FALLBACK_AFFINITY_TTL_MS);
}

export function __resetAiRouteAffinityForTests(): void {
  fallbackAffinityByTurnId.clear();
}

export function resolveAiProviderBaseUrl(config: AiProviderConfig): string {
  // Keep the config parameter in the public transport API even though every published tier now
  // shares one endpoint; callers do not need a provider-specific branch.
  void config;
  const cadApiBaseUrl = getCadApiBaseUrl();
  return `${cadApiBaseUrl}/api/ai/models`;
}

export function buildAiProviderTransportHeaders(
  _config: AiProviderConfig,
  usageContext?: AiUsageContext
): Record<string, string> {
  const session = getAuthSession();
  return {
    ...(session ? { Authorization: `Bearer ${session.accessToken}` } : {}),
    ...(usageContext ? buildAiUsageHeaders(usageContext) : {}),
  };
}

type AiProviderFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1]
) => Promise<Response>;

/**
 * Keep the large per-turn context out of HTTP headers. Provider SDKs expose a
 * fetch hook but do not expose a common request-body extension, so append the
 * reserved field at the final transport boundary before the request is sent.
 */
export function createAiProviderFetch(dynamicContext?: string): AiProviderFetch {
  if (!dynamicContext) return billingAwareFetch;

  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.delete(CAD_DYNAMIC_CONTEXT_BODY_FIELD);

    if (typeof init?.body !== 'string') {
      return billingAwareFetch(input, { ...init, headers });
    }

    try {
      const body = JSON.parse(init.body) as unknown;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        return billingAwareFetch(input, { ...init, headers });
      }

      return billingAwareFetch(input, {
        ...init,
        headers,
        body: JSON.stringify({
          ...(body as Record<string, unknown>),
          [CAD_DYNAMIC_CONTEXT_BODY_FIELD]: dynamicContext,
        }),
      });
    } catch {
      // Provider requests are JSON, but preserve the original request if a
      // custom provider sends a different body format.
      return billingAwareFetch(input, { ...init, headers });
    }
  };
}

/** Requests with a stream body cannot be replayed after a token refresh. */
function isRetryableBody(body: BodyInit | null | undefined): boolean {
  return !(typeof ReadableStream !== 'undefined' && body instanceof ReadableStream);
}

async function terminateDisabledAccount(response: Response): Promise<void> {
  if (response.status !== 403 || typeof response.clone !== 'function') return;
  try {
    const envelope = (await response.clone().json()) as ApiEnvelope<unknown>;
    if (envelope.code === AuthErrorCode.AccountDisabled) {
      await terminateAuthSession({ reason: 'account-disabled' });
    }
  } catch {
    // Preserve the original response when the body is not a JSON envelope.
  }
}

/**
 * Retry a 401 response once with freshly refreshed tokens. Returns null when
 * there is no session, refresh fails, or the retry is still unauthorized.
 */
async function retryWithRefreshedToken(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1]
): Promise<Response | null> {
  if (!getAuthSession()) return null;
  if (!isRetryableBody(init?.body)) {
    await terminateAuthSession({ reason: 'invalid-token' });
    return null;
  }
  try {
    await refreshSessionTokens(
      new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /i, '')
    );
  } catch {
    // refreshSessionTokens clears the session and starts a fresh login.
    return null;
  }
  const session = getAuthSession();
  if (!session) return null;

  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${session.accessToken}`);
  const response = await fetch(addCadRequestContextToFetchInput(input), { ...init, headers });
  if (response.status === 401) {
    await terminateAuthSession({ reason: 'invalid-token' });
    return null;
  }
  return response;
}

export async function billingAwareFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1]
): Promise<Response> {
  const headers = new Headers(init?.headers);
  const conversationId = headers.get('x-cad-conversation-id');
  const anonymous = !getAuthSession() && !headers.has('Authorization');
  if (anonymous && conversationId) {
    const token = readAnonymousRoutingToken(conversationId);
    if (token) headers.set('x-cad-routing-token', token);
  } else {
    headers.delete('x-cad-routing-token');
  }
  init = { ...init, headers };
  const affinityRequest = requestWithFallbackAffinity(init);
  let response = await fetch(addCadRequestContextToFetchInput(input), affinityRequest.init);
  const routingToken = response.headers?.get('x-cad-routing-token');
  if (anonymous && conversationId && routingToken) {
    rememberAnonymousRoutingToken(conversationId, routingToken);
  }
  if (response.status === 401) {
    // An expired access token is not "logged out" — refresh and retry once
    // before falling back to the login redirect.
    const hadSession = Boolean(getAuthSession());
    const retried = await retryWithRefreshedToken(input, affinityRequest.init);
    if (retried) {
      response = retried;
    } else if (retried === null && !hadSession) {
      notifyAuthRequired();
      return response;
    }
  }
  await terminateDisabledAccount(response);
  if (response.status === 402) notifyBillingRequired();
  rememberFallbackAffinity(response, affinityRequest.turnId);
  return watchStreamedFallbackAffinity(response, affinityRequest.turnId);
}
