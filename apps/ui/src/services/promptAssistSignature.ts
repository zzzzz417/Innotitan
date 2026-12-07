/**
 * Request signing for `/api/ai/prompt-assist`.
 *
 * Mirrors `backend/src/promptAssist/promptAssistSignature.ts` exactly: an HMAC-SHA256
 * over the caller's access token, the request payload, a timestamp and a single-use
 * nonce, keyed by a per-UTC-day key derived from the shared secret. The secret ships
 * in the bundle, so this only deters scripted reuse of the endpoint; the backend's
 * per-user daily quota is the real limit.
 */

const DEFAULT_SIGNING_SECRET = 'QOui5bIWdR9aP8IInVHA1Qr5Q_Nk9xzlz13DFtID2Ip5';
const SIGNATURE_VERSION = 'cad-pa-v1';

export const PROMPT_ASSIST_SIGNATURE_HEADERS = {
  timestamp: 'x-cad-pa-ts',
  nonce: 'x-cad-pa-nonce',
  signature: 'x-cad-pa-sig',
} as const;

export interface PromptAssistSignedPayload {
  mode: string;
  prompt: string;
  locale: string;
}

function signingSecret(): string {
  const configured = (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.VITE_PROMPT_ASSIST_SIGNING_SECRET?.trim();
  return configured || DEFAULT_SIGNING_SECRET;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', utf8(value)));
}

async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    utf8(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return toHex(await crypto.subtle.sign('HMAC', cryptoKey, utf8(message)));
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function signPromptAssistRequest(input: {
  secret?: string;
  timestamp: string;
  nonce: string;
  accessToken: string;
  payload: PromptAssistSignedPayload;
}): Promise<string> {
  const secret = input.secret ?? signingSecret();
  const day = new Date(Number(input.timestamp)).toISOString().slice(0, 10);
  const derivedKey = await sha256Hex(`${SIGNATURE_VERSION}:${secret}:${day}`);
  const canonical = [
    SIGNATURE_VERSION,
    input.timestamp,
    input.nonce,
    await sha256Hex(input.accessToken),
    await sha256Hex(
      JSON.stringify([input.payload.mode, input.payload.prompt, input.payload.locale])
    ),
  ].join('\n');
  return hmacSha256Hex(derivedKey, canonical);
}

/** Fresh signature headers for one attempt; a retried request must sign again. */
export async function buildPromptAssistSignatureHeaders(
  accessToken: string,
  payload: PromptAssistSignedPayload,
  now: number = Date.now()
): Promise<Record<string, string>> {
  const timestamp = String(now);
  const nonce = randomNonce();
  return {
    [PROMPT_ASSIST_SIGNATURE_HEADERS.timestamp]: timestamp,
    [PROMPT_ASSIST_SIGNATURE_HEADERS.nonce]: nonce,
    [PROMPT_ASSIST_SIGNATURE_HEADERS.signature]: await signPromptAssistRequest({
      timestamp,
      nonce,
      accessToken,
      payload,
    }),
  };
}
