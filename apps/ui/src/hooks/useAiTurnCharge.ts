import { useEffect, useState } from 'react';
import { getAiTurnCharge, type AiTurnCharge } from '../services/billingService';
import { isCadApiConfigured } from '../services/cadApiConfig';
import { useAuthSession } from '../stores/authStore';

/** Settlement runs right after a response ends, so a just-finished turn may still be pending. */
const PENDING_RETRY_DELAYS_MS = [1_500, 3_000, 6_000];

export type AiTurnChargeState =
  | { status: 'idle' | 'loading' | 'unavailable' }
  | { status: 'pending' | 'ready'; charge: AiTurnCharge };

/** Settled charges never change, so they are kept for the session. */
const settledCharges = new Map<string, AiTurnCharge>();

/** Test-only reset of the settled-charge cache. */
export function resetAiTurnChargeCacheForTests(): void {
  settledCharges.clear();
}

/**
 * The credits a finished turn used, for signed-in users. Loads only while `enabled`, so a long
 * transcript does not query every turn it shows.
 */
export function useAiTurnCharge(turnId: string | undefined, enabled: boolean): AiTurnChargeState {
  const signedIn = Boolean(useAuthSession()) && isCadApiConfigured();
  const cached = turnId ? settledCharges.get(turnId) : undefined;
  const [state, setState] = useState<AiTurnChargeState>(
    cached ? { status: 'ready', charge: cached } : { status: 'idle' }
  );

  useEffect(() => {
    if (!turnId || !signedIn) {
      setState({ status: 'idle' });
      return;
    }
    const known = settledCharges.get(turnId);
    if (known) {
      setState({ status: 'ready', charge: known });
      return;
    }
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      try {
        const charge = await getAiTurnCharge(turnId);
        if (cancelled) return;
        if (charge.pendingRequests === 0) {
          settledCharges.set(turnId, charge);
          setState({ status: 'ready', charge });
          return;
        }
        setState({ status: 'pending', charge });
        const delay = PENDING_RETRY_DELAYS_MS[attempt];
        if (delay !== undefined) timer = setTimeout(() => void load(attempt + 1), delay);
      } catch {
        // The usage readout is advisory; a failed lookup only hides the credits.
        if (!cancelled) setState({ status: 'unavailable' });
      }
    };
    setState((current) => (current.status === 'idle' ? { status: 'loading' } : current));
    void load(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [turnId, signedIn, enabled]);

  return state;
}
