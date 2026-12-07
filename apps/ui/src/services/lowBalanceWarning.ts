import { toast } from 'sonner';
import { t } from '../i18n';
import { getAuthSession } from '../stores/authStore';
import { isCadApiConfigured } from './cadApiConfig';
import { getBillingAccount, type BillingAccount } from './billingService';

const PLAN_WARNING_RATIO = 0.05;
const MIN_WARNING_CREDITS = 50;
const NO_PLAN_WARNING_CREDITS = 25;

let warnedThisSession = false;

function formatCredits(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

/**
 * Whether the balance is low enough to warn about. Accounts that never held
 * credits (billing disabled, no grants) must stay silent — a permanent warning
 * on a zero-credit account in off mode would be noise, not signal.
 */
export function isBalanceLow(account: BillingAccount): boolean {
  const { availableCredits, totalCredits } = account.balance;
  if (account.currentPlan) {
    const threshold = Math.max(
      MIN_WARNING_CREDITS,
      account.currentPlan.monthlyCredits * PLAN_WARNING_RATIO
    );
    return availableCredits <= threshold;
  }
  return totalCredits > 0 && availableCredits <= NO_PLAN_WARNING_CREDITS;
}

/**
 * Check the balance after an AI turn and surface a one-per-session warning
 * before the user hits a hard 402 mid-turn. Never throws: this is advisory.
 */
export async function maybeWarnLowBalance(): Promise<void> {
  if (warnedThisSession) return;
  if (!isCadApiConfigured() || !getAuthSession()) return;
  try {
    const account = await getBillingAccount();
    if (!isBalanceLow(account)) return;
    warnedThisSession = true;
    toast.warning(
      t('billing.lowBalanceWarning', {
        credits: formatCredits(account.balance.availableCredits),
      }),
      { id: 'billing-low-balance' }
    );
  } catch {
    // Balance checks are best-effort; a failed poll must not surface anywhere.
  }
}

/** Test-only reset for the per-session warning latch. */
export function resetLowBalanceWarningForTests(): void {
  warnedThisSession = false;
}
