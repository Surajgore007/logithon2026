/** Money is stored as integer minor units (paise, cents) plus an ISO currency code. */
const ZERO_DECIMAL = new Set(['JPY']);
export const minorDigits = (currency: string) => (ZERO_DECIMAL.has(currency) ? 0 : 2);

export function toMinor(amount: number | string, currency: string): number {
  const n = typeof amount === 'string' ? Number(amount.replace(/,/g, '')) : amount;
  if (!Number.isFinite(n)) throw new Error(`Invalid amount: ${amount}`);
  return Math.round(n * 10 ** minorDigits(currency));
}
export const fromMinor = (minor: number, currency: string) => minor / 10 ** minorDigits(currency);

export function formatMoney(minor: number | null | undefined, currency: string | null | undefined, locale = 'en-IN'): string {
  if (minor == null || !currency) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    maximumFractionDigits: minorDigits(currency),
    minimumFractionDigits: 0,
  }).format(fromMinor(minor, currency));
}

/** Times are stored in UTC and shown in IST by default. */
export const DEFAULT_TZ = 'Asia/Kolkata';

export function formatDateTime(iso: string | Date | null | undefined, opts: { tz?: string; locale?: string; dateOnly?: boolean } = {}): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(opts.locale ?? 'en-IN', {
    timeZone: opts.tz ?? DEFAULT_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...(opts.dateOnly ? {} : { hour: '2-digit', minute: '2-digit', hour12: true }),
  }).format(d);
}
export const formatDate = (iso: string | Date | null | undefined, tz?: string) => formatDateTime(iso, { tz, dateOnly: true });

export function relativeTime(iso: string | Date | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = typeof iso === 'string' ? new Date(iso).getTime() : iso.getTime();
  const diff = t - now;
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86400_000, 'day'],
    [3600_000, 'hour'],
    [60_000, 'minute'],
  ];
  for (const [ms, name] of units) {
    if (abs >= ms) {
      const n = Math.round(abs / ms);
      const label = `${n} ${name}${n === 1 ? '' : 's'}`;
      return diff < 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return 'just now';
}

export const formatWeight = (kg: number | null | undefined) => (kg == null ? '—' : `${new Intl.NumberFormat('en-IN').format(kg)} kg`);
