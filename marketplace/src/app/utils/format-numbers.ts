/** "Ξ68.3", "Ξ0.0042", "Ξ1,208" (as the stats bar shows ETH) */
export function formatEth(value: number): string {
  const digits = value >= 100 ? 0 : value >= 1 ? 1 : value > 0 ? 4 : 0;
  return `Ξ${value.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
}

/** "1,208" */
export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/** "$1,208", "$12.40", "<$0.01" */
export function formatUsd(value: number): string {
  if (value > 0 && value < .01) return '<$0.01';
  const digits = value >= 100 ? 0 : 2;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** A wallet in three characters, as the home page's Live tab shows them: "0x5a…" → "5a3" */
export function shortWallet(address?: string | null): string {
  return address ? address.toLowerCase().replace(/^0x/, '').slice(0, 3) : '';
}
