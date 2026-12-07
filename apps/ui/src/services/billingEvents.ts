export const BILLING_REQUIRED_EVENT = 'innocad:billing-required';

export function notifyBillingRequired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BILLING_REQUIRED_EVENT));
  }
}
