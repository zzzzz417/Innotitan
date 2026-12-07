import { apiGet, apiPost } from './apiClient';

export interface SubscriptionPeriod {
  id: string;
  planId: string;
  planCode: string;
  planName: string;
  themeColor: string;
  monthlyCredits: number;
  startsAt: string;
  endsAt: string;
  status: 'scheduled' | 'active' | 'expired';
}

export interface BillingAccount {
  user: {
    userId: string;
    username: string;
    avatar: string | null;
    nickname: string | null;
    email: string | null;
    phone: string | null;
    registerSource: string | null;
    registeredAt: string | null;
    firstSeenAt: string;
    lastLoginAt: string | null;
    lastActivityAt: string;
    lastAiActivityAt: string | null;
  };
  balance: {
    totalCredits: number;
    availableCredits: number;
    reservedCredits: number;
    expiringCredits: number;
    expiresAt: string | null;
  };
  currentPlan: SubscriptionPeriod | null;
  /** Latest ends_at across the active period and any queued renewals. */
  coverageEndsAt: string | null;
  queuedRenewals: SubscriptionPeriod[];
}

export interface BillingPlan {
  id: string;
  code: string;
  name: string;
  description: string;
  themeColor: string;
  pageUrl: string;
  benefits?: string[] | null;
  monthlyCredits: number;
  sortOrder: number;
}

export interface BillingLedgerEntry {
  id: string;
  type: string;
  description: string;
  deltaCredits: number;
  balanceAfterCredits: number;
  tier: string | null;
  usageSource: 'provider' | 'estimated' | null;
  relatedId: string | null;
  sessionId: string | null;
  turnId: string | null;
  requestCount: number;
  createdAt: string;
}

export interface BillingLedgerPage {
  items: BillingLedgerEntry[];
  total: number;
}

export interface BillingLedgerFilters {
  type?: string;
  from?: string;
  to?: string;
}

export interface RedemptionLinkSettings {
  url: string;
  text: string;
}

export const getBillingAccount = (): Promise<BillingAccount> =>
  apiGet<BillingAccount>('/api/billing/me');

export const getBillingPlans = (): Promise<BillingPlan[]> =>
  apiGet<BillingPlan[]>('/api/billing/plans');

export const getRedemptionLinkSettings = (): Promise<RedemptionLinkSettings> =>
  apiGet<RedemptionLinkSettings>('/api/billing/redemption-link');

export const getBillingLedger = (
  page = 1,
  size = 30,
  filters: BillingLedgerFilters = {}
): Promise<BillingLedgerPage> =>
  apiGet<BillingLedgerPage>('/api/billing/ledger', { page, size, ...filters });

export const redeemBillingCard = (code: string, idempotencyKey: string): Promise<BillingAccount> =>
  apiPost<BillingAccount>('/api/billing/cards/redeem', { code, idempotencyKey });

/** What one AI conversation turn cost, summed over its model requests. */
export interface AiTurnCharge {
  turnId: string;
  /** Model requests that went through billing (shadow included); 0 when billing is off. */
  billedRequests: number;
  /** Requests whose charge is not settled yet. */
  pendingRequests: number;
  /** Credits actually deducted. */
  chargedCredits: number;
  /** Credits calculated in shadow mode, which were not deducted. */
  shadowCredits: number;
}

export const getAiTurnCharge = (turnId: string): Promise<AiTurnCharge> =>
  apiGet<AiTurnCharge>(`/api/billing/turns/${encodeURIComponent(turnId)}/charge`);
