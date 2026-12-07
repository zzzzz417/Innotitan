import { useEffect } from 'react';
import { getBillingAccount } from '../services/billingService';
import { isCadApiConfigured } from '../services/cadApiConfig';
import { getAuthSession, updateAuthUser, useAuthSession } from '../stores/authStore';

/** Synchronize the CAD-owned avatar once when an authenticated Web user enters the app. */
export function WebUserProfileSync() {
  const userId = useAuthSession()?.user.userId;

  useEffect(() => {
    if (!userId || !isCadApiConfigured()) return;

    let cancelled = false;
    const avatarAtRequestStart = getAuthSession()?.user.avatar;

    void getBillingAccount()
      .then((account) => {
        if (cancelled) return;
        const currentSession = getAuthSession();
        if (!currentSession || currentSession.user.userId !== userId) return;

        // Do not let this startup response replace an avatar uploaded while
        // the account request was still in flight.
        if (currentSession.user.avatar !== avatarAtRequestStart) return;

        const refreshedAvatar = account.user.avatar?.trim();
        if (!refreshedAvatar) return;
        if (currentSession.user.avatar !== refreshedAvatar) {
          updateAuthUser({ avatar: refreshedAvatar });
        }
      })
      .catch(() => {
        // Best-effort startup sync: the persisted avatar/initial remains usable.
      });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  return null;
}
