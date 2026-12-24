// Each formatter made once: toLocaleString builds a new one on every call, slow enough to hold up a
// page that formats hundreds of numbers each time it redraws (the market tables)
const formatters = new Map<string, Intl.NumberFormat>();
function formatter(min: number, max: number): Intl.NumberFormat {
  const key = `${min}-${max}`;
  let format = formatters.get(key);
  if (!format) {
    format = new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });
    formatters.set(key, format);
  }
  return format;
}

/** "Ξ68.3", "Ξ0.0042", "Ξ1,208" (as the stats bar shows ETH) */
export function formatEth(value: number): string {
  const digits = value >= 100 ? 0 : value >= 1 ? 1 : value > 0 ? 4 : 0;
  return `Ξ${formatter(0, digits).format(value)}`;
}

/** "1,208" */
export function formatCount(value: number): string {
  return formatter(0, 3).format(value);
}

/** "$1,208", "$12.40", "<$0.01" */
export function formatUsd(value: number): string {
  if (value > 0 && value < .01) return '<$0.01';
  const digits = value >= 100 ? 0 : 2;
  return `$${formatter(digits, digits).format(value)}`;
}

/** A wallet in three characters, as the home page's Live tab shows them: "0x5a…" → "5a3" */
export function shortWallet(address?: string | null): string {
  return address ? address.toLowerCase().replace(/^0x/, '').slice(0, 3) : '';
}
