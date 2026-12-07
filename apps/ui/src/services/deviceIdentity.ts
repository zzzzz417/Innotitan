export const AI_USAGE_DID_KEY = 'innocad-studio:ai-usage-did';
const LEGACY_AI_USAGE_CLIENT_ID_KEY = 'innocad-studio:ai-usage-client-id';
const DID_PATTERN = /^\d{16}$/;

let memoryDid: string | null = null;

function randomInteger(maxExclusive: number): number {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    return Math.floor(Math.random() * maxExclusive);
  }

  const byte = new Uint8Array(1);
  const unbiasedLimit = Math.floor(256 / maxExclusive) * maxExclusive;
  do {
    cryptoApi.getRandomValues(byte);
  } while (byte[0] >= unbiasedLimit);
  return byte[0] % maxExclusive;
}

function createNumericDid(): string {
  const digits = [String(randomInteger(9) + 1)];
  for (let index = 1; index < 16; index += 1) {
    digits.push(String(randomInteger(10)));
  }
  return digits.join('');
}

export function getOrCreateAiUsageDid(): string {
  try {
    const existing = localStorage.getItem(AI_USAGE_DID_KEY);
    if (existing && DID_PATTERN.test(existing)) {
      memoryDid = existing;
      return existing;
    }
    const legacy = localStorage.getItem(LEGACY_AI_USAGE_CLIENT_ID_KEY);
    if (legacy && DID_PATTERN.test(legacy)) {
      localStorage.setItem(AI_USAGE_DID_KEY, legacy);
      localStorage.removeItem(LEGACY_AI_USAGE_CLIENT_ID_KEY);
      memoryDid = legacy;
      return legacy;
    }
    if (legacy) {
      localStorage.removeItem(LEGACY_AI_USAGE_CLIENT_ID_KEY);
    }
  } catch {
    if (memoryDid) return memoryDid;
  }

  if (memoryDid) return memoryDid;

  const did = createNumericDid();
  memoryDid = did;
  try {
    localStorage.setItem(AI_USAGE_DID_KEY, did);
  } catch {
    // In-memory identity still keeps requests non-blocking when storage is unavailable.
  }
  return did;
}

export function __resetDeviceIdentityForTests(): void {
  memoryDid = null;
}
