/**
 * Format checks for Indian business identifiers. These prove a number is *well-formed*,
 * never that it is genuine or belongs to the company. The UI must say "format checked",
 * not "verified", unless an official API confirmed it (see DECISIONS.md D-05).
 */

export type KycField = 'gstin' | 'pan' | 'iec' | 'cha_licence';
export interface FormatCheck {
  field: KycField;
  value: string;
  ok: boolean;
  message: string;
}

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const PAN_HOLDER: Record<string, string> = {
  P: 'individual', C: 'company', H: 'HUF', F: 'firm / LLP', A: 'association of persons', T: 'trust',
  B: 'body of individuals', L: 'local authority', J: 'artificial juridical person', G: 'government',
};

export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]!);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

export function checkPan(raw: string): FormatCheck {
  const value = raw.trim().toUpperCase();
  if (!PAN_RE.test(value)) return { field: 'pan', value, ok: false, message: 'PAN must be 5 letters, 4 digits, 1 letter (e.g. AAACS1234K)' };
  const holder = PAN_HOLDER[value[3]!];
  if (!holder) return { field: 'pan', value, ok: false, message: `4th character "${value[3]}" is not a valid PAN holder type` };
  return { field: 'pan', value, ok: true, message: `Format valid (holder type: ${holder})` };
}

export function checkGstin(raw: string, pan?: string | null): FormatCheck {
  const value = raw.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value))
    return { field: 'gstin', value, ok: false, message: 'GSTIN must be 15 characters: state code, PAN, entity number, Z, check digit' };
  const state = Number(value.slice(0, 2));
  if (state < 1 || (state > 38 && state !== 97 && state !== 99)) return { field: 'gstin', value, ok: false, message: `State code ${value.slice(0, 2)} is not valid` };
  if (gstinCheckChar(value.slice(0, 14)) !== value[14]) return { field: 'gstin', value, ok: false, message: 'Check digit does not match – probably a typo' };
  if (pan && value.slice(2, 12) !== pan.trim().toUpperCase())
    return { field: 'gstin', value, ok: false, message: 'The PAN inside this GSTIN does not match the PAN you entered' };
  return { field: 'gstin', value, ok: true, message: 'Format and check digit valid' };
}

export function checkIec(raw: string, pan?: string | null): FormatCheck {
  const value = raw.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(value)) return { field: 'iec', value, ok: false, message: 'IEC must be 10 letters or digits' };
  if (pan && PAN_RE.test(value) && value !== pan.trim().toUpperCase())
    return { field: 'iec', value, ok: true, message: 'Format valid. Note: IECs issued since 2020 usually equal the PAN – this one differs' };
  return { field: 'iec', value, ok: true, message: 'Format valid' };
}

export function checkChaLicence(raw: string): FormatCheck {
  const value = raw.trim().toUpperCase();
  const ok = /^[A-Z0-9][A-Z0-9/\-. ]{2,29}$/.test(value);
  return {
    field: 'cha_licence',
    value,
    ok,
    message: ok
      ? 'Recorded. Customs broker licence numbers have no national format – an admin checks it against the licence copy'
      : 'Enter the licence number as printed on your customs broker licence',
  };
}

export function checkKyc(input: { gstin?: string | null; pan?: string | null; iec?: string | null; chaLicence?: string | null }): FormatCheck[] {
  const out: FormatCheck[] = [];
  if (input.pan) out.push(checkPan(input.pan));
  if (input.gstin) out.push(checkGstin(input.gstin, input.pan));
  if (input.iec) out.push(checkIec(input.iec, input.pan));
  if (input.chaLicence) out.push(checkChaLicence(input.chaLicence));
  return out;
}

/** Builds a well-formed (fake) GSTIN for demo data. */
export function demoGstin(stateCode: string, pan: string, entity = '1'): string {
  const first14 = `${stateCode}${pan}${entity}Z`;
  return first14 + gstinCheckChar(first14);
}
