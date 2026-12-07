/**
 * Authenticated API client for CAD business endpoints.
 *
 * Responsibilities:
 *   - Inject `Authorization: Bearer <accessToken>` from authStore
 *   - Pre-emptively refresh the access token if it's close to expiring
 *   - On HTTP 401, attempt a one-shot refresh + retry; if refresh fails,
 *     clear the session and start a fresh login
 *   - Unwrap the InnoSOC envelope ({ code, message, data })
 *   - Surface the 40901 project source conflict as a typed exception
 *
 * Intentionally bypassed by ssoService (token exchange / refresh / userinfo),
 * since those endpoints either don't need a Bearer token or are themselves
 * the refresh path.
 */

import {
  applyDesktopAccessSnapshot,
  getAuthSession,
  isAccessTokenExpiringSoon,
  updateAuthTokens,
} from '../stores/authStore';
import { getDesktopAuthBridge } from '../platform/desktopAuth';
import { terminateAuthSession } from '../auth/authTermination';
import type { ApiEnvelope } from '../types/auth';
import { AuthErrorCode } from '../types/auth';
import type { ConflictData } from '../types/cloudProject';
import type { AiConversationConflict } from '../types/aiConversation';
import { isCadApiConfigured } from './cadApiConfig';
import { buildCadRequestUrl } from './cadRequestContext';
import { refreshAccessToken } from './ssoService';
import { notifyAuthRequired } from './authEvents';
import { notifyBillingRequired } from './billingEvents';
import { assertCanonicalUserIds } from './userIdSafety';

// ----------------------------------------------------------------------------
// Errors
// ----------------------------------------------------------------------------

export class ApiError extends Error {
  readonly code: number;
  readonly httpStatus: number;
  constructor(code: number, message: string, httpStatus: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** Thrown when the backend returns business code 40901 on a source update. */
export class ProjectConflictError extends Error {
  readonly conflict: ConflictData;
  constructor(message: string, conflict: ConflictData) {
    super(message);
    this.name = 'ProjectConflictError';
    this.conflict = conflict;
  }
}

/** Thrown when a conversation update was based on an older cloud revision. */
export class ConversationConflictError extends Error {
  readonly conflict: AiConversationConflict;
  constructor(message: string, conflict: AiConversationConflict) {
    super(message);
    this.name = 'ConversationConflictError';
    this.conflict = conflict;
  }
}

/** Thrown when the user is logged out (no session or refresh failed). */
export class NotAuthenticatedError extends Error {
  constructor(message = '尚未登录') {
    super(message);
    this.name = 'NotAuthenticatedError';
  }
}

// ----------------------------------------------------------------------------
// Refresh serialization
// ----------------------------------------------------------------------------

let refreshInFlight: { ownerId: string; promise: Promise<void> } | null = null;

/** Token rotation is allowed; changing the owning account cancels an old operation. */
export function assertApiRequestOwner(ownerId: string | null): void {
  if ((getAuthSession()?.user.userId ?? null) !== ownerId) {
    throw new NotAuthenticatedError('登录账号已变更，请重新操作。');
  }
}

/**
 * Serialized one-shot token refresh shared by every authenticated transport.
 *
 * Any refresh failure terminates the local session and starts a fresh login.
 * Continuing with the stale credentials would leave the app in a broken,
 * repeatedly unauthorized state.
 */
export async function refreshSessionTokens(rejectedAccessToken?: string): Promise<void> {
  const session = getAuthSession();
  if (!session) return;
  const ownerId = session.user.userId;
  if (!refreshInFlight || refreshInFlight.ownerId !== ownerId) {
    const desktop = getDesktopAuthBridge();
    const refresh = async () => {
      if (desktop) {
        const snapshot = await desktop.refreshSession(rejectedAccessToken);
        assertApiRequestOwner(ownerId);
        applyDesktopAccessSnapshot(snapshot);
        if (!snapshot.session) throw new NotAuthenticatedError();
      } else {
        if (!session.refreshToken) throw new NotAuthenticatedError();
        const tokens = await refreshAccessToken(session.refreshToken);
        assertApiRequestOwner(ownerId);
        updateAuthTokens(tokens);
      }
    };
    const operation = refresh()
      .catch(async (err) => {
        if (!desktop && getAuthSession()?.user.userId === ownerId)
          await terminateAuthSession({ reason: 'refresh-rejected' });
        throw err;
      })
      .finally(() => {
        if (refreshInFlight?.promise === operation) refreshInFlight = null;
      });
    refreshInFlight = { ownerId, promise: operation };
  }
  await refreshInFlight.promise;
  assertApiRequestOwner(ownerId);
}

async function refreshForUnauthorizedRequest(requestAccessToken: string | null): Promise<void> {
  const session = getAuthSession();
  if (!session) {
    notifyAuthRequired();
    throw new NotAuthenticatedError();
  }

  // A slower request can receive a 401 after another request has already
  // refreshed the shared session. In that case, replay with the new token
  // instead of rotating the refresh token a second time.
  if (requestAccessToken && session.accessToken !== requestAccessToken) return;

  await refreshSessionTokens(requestAccessToken ?? undefined);
}

/** Refresh the access token when it is expired or about to expire. */
export async function ensureFreshAccessToken(): Promise<void> {
  if (!isAccessTokenExpiringSoon()) return;
  await refreshSessionTokens();
}

// ----------------------------------------------------------------------------
// Core fetch wrapper
// ----------------------------------------------------------------------------

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Query params appended to URL. */
  query?: Record<string, string | number | boolean | undefined | null>;
  /** JSON body. Adds `Content-Type: application/json` automatically. */
  body?: unknown;
  /** Binary request body, mutually exclusive with JSON body. Replayed unchanged after refresh. */
  rawBody?: Uint8Array;
  /** A successful octet-stream response is read incrementally under this byte limit. */
  binaryResponseLimit?: number;
  /** Extra headers (won't overwrite Authorization unless explicitly set). */
  headers?: Record<string, string>;
  /** Skip auto refresh + Bearer header. Used internally for endpoints like /api/auth/captcha. */
  anonymous?: boolean;
  /** Abort the underlying request, used by long-running client-side tool calls. */
  signal?: AbortSignal;
  /**
   * Extra headers derived from the access token actually sent. Runs once per attempt,
   * so a retry after a token refresh is signed with the new token.
   */
  signRequest?: (accessToken: string) => Promise<Record<string, string>>;
  /**
   * Upper bound for the whole request, including a token refresh and its replay. Expiry aborts
   * the transport and rejects with a retryable 408 so a stalled connection cannot block callers.
   */
  timeoutMs?: number;
}

/** Business code for a client-side request deadline; shares the retryable HTTP 408 status. */
export const API_REQUEST_TIMEOUT_CODE = 40800;

function buildUrl(path: string, query?: ApiRequestOptions['query']): string {
  if (!isCadApiConfigured()) {
    throw new ApiError(0, 'CAD API 未配置，请确认前端 /api 代理已指向 CAD 后端并重启开发服务器', 0);
  }
  return buildCadRequestUrl(path, query);
}

async function rawFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

function assertRequestNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
}

async function readBinaryResponse(
  response: Response,
  limit: number,
  assertOwner: () => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(502, '原件响应缺少可读取的数据流', 502);
  const chunks: Uint8Array[] = [];
  let length = 0;
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const header = response.headers.get('content-length');
    if (header !== null && (!/^\d+$/.test(header) || Number(header) > limit))
      throw new ApiError(413, '原件响应超过允许大小', 413);
    while (true) {
      assertRequestNotAborted(signal);
      assertOwner();
      const { done, value } = await reader.read();
      assertRequestNotAborted(signal);
      assertOwner();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new ApiError(413, '原件响应超过允许大小', 413);
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function performRequestAttempt<T>(
  path: string,
  options: ApiRequestOptions,
  attempt: number,
  ownerId: string | null
): Promise<T> {
  const assertOwner = () => {
    if (!options.anonymous) assertApiRequestOwner(ownerId);
  };
  assertOwner();
  const url = buildUrl(path, options.query);

  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let requestAccessToken: string | null = null;
  if (options.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.rawBody !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/octet-stream';
  }

  if (!options.anonymous) {
    try {
      await ensureFreshAccessToken();
      assertOwner();
    } catch (error) {
      throw new NotAuthenticatedError(error instanceof Error ? error.message : '会话刷新失败');
    }
    const session = getAuthSession();
    if (!session) {
      notifyAuthRequired();
      throw new NotAuthenticatedError();
    }
    if (!headers.Authorization) {
      headers.Authorization = `Bearer ${session.accessToken}`;
      requestAccessToken = session.accessToken;
    } else if (headers.Authorization === `Bearer ${session.accessToken}`) {
      requestAccessToken = session.accessToken;
    }
    if (options.signRequest) {
      Object.assign(headers, await options.signRequest(session.accessToken));
    }
  }

  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    signal: options.signal,
  };
  if (options.body !== undefined) {
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  if (options.rawBody !== undefined) init.body = options.rawBody.slice().buffer;

  assertRequestNotAborted(options.signal);
  assertOwner();
  const response = await rawFetch(url, init);
  assertOwner();

  // HTTP 401 → try a one-shot refresh+retry, otherwise log out and send user to login
  if (response.status === AuthErrorCode.Unauthorized && !options.anonymous && attempt === 0) {
    try {
      await refreshForUnauthorizedRequest(requestAccessToken);
      assertOwner();
    } catch (err) {
      throw new NotAuthenticatedError(err instanceof Error ? err.message : '会话刷新失败');
    }
    return performRequestAttempt<T>(path, options, attempt + 1, ownerId);
  }

  if (response.status === AuthErrorCode.Unauthorized) {
    await terminateAuthSession({ reason: 'invalid-token' });
    throw new NotAuthenticatedError();
  }

  if (
    options.binaryResponseLimit !== undefined &&
    response.ok &&
    response.headers.get('content-type')?.split(';')[0].trim() === 'application/octet-stream'
  ) {
    return (await readBinaryResponse(
      response,
      options.binaryResponseLimit,
      assertOwner,
      options.signal
    )) as T;
  }

  let envelope: ApiEnvelope<unknown>;
  try {
    envelope = (await response.json()) as ApiEnvelope<unknown>;
  } catch {
    throw new ApiError(response.status, `HTTP ${response.status}`, response.status);
  }
  assertOwner();

  // Some CAD/SSO deployments report authentication failure in the normalized
  // envelope while keeping HTTP 200. Treat it exactly like an HTTP 401.
  if (envelope.code === AuthErrorCode.Unauthorized && !options.anonymous) {
    if (attempt === 0 && getAuthSession()) {
      try {
        await refreshForUnauthorizedRequest(requestAccessToken);
        assertOwner();
      } catch (error) {
        throw new NotAuthenticatedError(error instanceof Error ? error.message : '会话刷新失败');
      }
      return performRequestAttempt<T>(path, options, attempt + 1, ownerId);
    }
    await terminateAuthSession({ reason: 'invalid-token' });
    throw new NotAuthenticatedError(envelope.message || '会话已过期');
  }

  if (envelope.code === AuthErrorCode.AccountDisabled && !options.anonymous) {
    await terminateAuthSession({ reason: 'account-disabled' });
    throw new NotAuthenticatedError(envelope.message || '账号已被禁用');
  }

  // Some endpoints (e.g. asset upload) might return code=0 on success.
  if (envelope.code === 200 || envelope.code === 0) {
    if (options.binaryResponseLimit !== undefined)
      throw new ApiError(502, '原件下载返回了非二进制数据', 502);
    try {
      assertCanonicalUserIds(envelope.data);
    } catch (error) {
      throw new ApiError(
        500,
        error instanceof Error ? error.message : 'API 返回了无效的用户 ID',
        response.status
      );
    }
    return envelope.data as T;
  }

  if (envelope.code === AuthErrorCode.ProjectSourceConflict) {
    throw new ProjectConflictError(
      envelope.message || '项目源码版本冲突',
      envelope.data as ConflictData
    );
  }

  if (envelope.code === AuthErrorCode.ConversationRevisionConflict) {
    throw new ConversationConflictError(
      envelope.message || 'Conversation revision conflict',
      envelope.data as AiConversationConflict
    );
  }

  if (envelope.code === 40201) {
    notifyBillingRequired();
  }

  throw new ApiError(envelope.code, envelope.message || '请求失败', response.status);
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  if (options.rawBody !== undefined && options.body !== undefined)
    throw new TypeError('Choose a JSON body or a binary body, not both');
  if (
    options.binaryResponseLimit !== undefined &&
    (!Number.isSafeInteger(options.binaryResponseLimit) || options.binaryResponseLimit <= 0)
  )
    throw new TypeError('Binary response limit must be a positive integer');
  const frozenOptions =
    options.rawBody === undefined ? options : { ...options, rawBody: options.rawBody.slice() };
  return performRequest<T>(path, frozenOptions, getAuthSession()?.user.userId ?? null);
}

async function performRequest<T>(
  path: string,
  options: ApiRequestOptions,
  ownerId: string | null
): Promise<T> {
  const { timeoutMs } = options;
  if (timeoutMs === undefined) return performRequestAttempt<T>(path, options, 0, ownerId);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new TypeError('Request timeout must be a positive number');

  const controller = new AbortController();
  const callerSignal = options.signal;
  const forwardAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) forwardAbort();
  else callerSignal?.addEventListener('abort', forwardAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new ApiError(API_REQUEST_TIMEOUT_CODE, '请求超时，请检查网络后重试', 408);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      performRequestAttempt<T>(path, { ...options, signal: controller.signal }, 0, ownerId),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}

export const apiGet = <T>(path: string, query?: ApiRequestOptions['query']): Promise<T> =>
  apiRequest<T>(path, { method: 'GET', query });

export const apiPost = <T>(
  path: string,
  body?: unknown,
  query?: ApiRequestOptions['query']
): Promise<T> => apiRequest<T>(path, { method: 'POST', body, query });

export const apiPut = <T>(
  path: string,
  body?: unknown,
  query?: ApiRequestOptions['query']
): Promise<T> => apiRequest<T>(path, { method: 'PUT', body, query });

export const apiPatch = <T>(
  path: string,
  body?: unknown,
  query?: ApiRequestOptions['query']
): Promise<T> => apiRequest<T>(path, { method: 'PATCH', body, query });

export const apiDelete = <T>(path: string, query?: ApiRequestOptions['query']): Promise<T> =>
  apiRequest<T>(path, { method: 'DELETE', query });
