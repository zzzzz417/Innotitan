/** Anonymous binding tokens stay on this device and never enter cloud transcripts. */
const PREFIX = 'innocad.anonymous-routing.';
const memoryTokens = new Map<string, string>();
const VALID_TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

export function readAnonymousRoutingToken(conversationId: string): string | null {
  const cached = memoryTokens.get(conversationId);
  if (cached) return cached;
  try {
    const token = localStorage.getItem(`${PREFIX}${conversationId}`);
    if (token && VALID_TOKEN.test(token)) {
      memoryTokens.set(conversationId, token);
      return token;
    }
  } catch {
    // The in-memory token still supports this conversation when storage is disabled.
  }
  return null;
}

export function rememberAnonymousRoutingToken(conversationId: string, token: string): void {
  if (!VALID_TOKEN.test(token)) return;
  memoryTokens.set(conversationId, token);
  try {
    localStorage.setItem(`${PREFIX}${conversationId}`, token);
  } catch {
    // Preserve the current tab's binding even if browser storage is full/unavailable.
  }
}

export function resetAnonymousRoutingMemoryForTests(): void {
  memoryTokens.clear();
}
