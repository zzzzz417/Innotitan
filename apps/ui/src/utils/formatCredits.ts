/** Credits to two decimals; a charge too small to show reads as "<0.01" rather than 0. */
export function formatCredits(value: number): string {
  if (value > 0 && value < 0.01) return '<0.01';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
}
