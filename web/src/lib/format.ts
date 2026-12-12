const IST = 'Asia/Kolkata';

export const fmtDate = (v?: string | Date | null) => {
  if (!v) return '—';
  // Plain YYYY-MM-DD values are calendar dates, not instants: show them as entered.
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  return new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: IST });
};

export const fmtDateTime = (v?: string | Date | null) =>
  v ? `${new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: IST })} IST` : '—';

export function timeAgo(v?: string | Date | null) {
  if (!v) return '';
  const diff = Date.now() - new Date(v).getTime();
  const units: [number, string][] = [
    [86_400_000 * 30, 'mo'],
    [86_400_000, 'd'],
    [3_600_000, 'h'],
    [60_000, 'm'],
  ];
  for (const [ms, label] of units) if (Math.abs(diff) >= ms) return diff < 0 ? `in ${Math.floor(-diff / ms)}${label}` : `${Math.floor(diff / ms)}${label} ago`;
  return 'just now';
}

export const currencyDigits = (currency: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;

export function fmtMoneyMinor(minor?: number | string | null, currency?: string | null) {
  if (minor === null || minor === undefined || !currency) return '—';
  const digits = currencyDigits(currency);
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: digits }).format(Number(minor) / 10 ** digits);
}

export const fmtNum = (n?: number | string | null, unit = '') => (n === null || n === undefined || n === '' ? '—' : `${Number(n).toLocaleString('en-IN')}${unit}`);

export const fmtBytes = (n?: number | null) => (!n ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: IST });
