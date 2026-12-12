import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { REGISTRY_DISCLAIMER, REGISTRY_NO_MATCH, REGISTRY_STALE, normaliseLicence } from '@softlink/shared';
import { config } from '../../config';
import { db, tx } from '../../db/client';
import { registryBrokers, registryEvents, registrySources } from '../../db/schema';
import { sha256 } from '../../lib/crypto';
import { newId } from '../../lib/ids';
import { storage } from '../../platform/storage';

/**
 * Customs Broker registry built from official public notices.
 *
 * Source reality (checked December 2026): Mumbai Customs Zone-I publishes no downloadable master
 * list of all brokers. It publishes dated notices and orders – validity extensions, restorations,
 * activations, inoperative notices, suspensions, suspension continuations and revocations – each
 * as a PDF with a descriptive title. We import those notice indexes, keep the original pages,
 * and extract licence numbers and names from the titles. Nothing is generated or guessed:
 * a title without a licence number is stored without one and marked for manual review.
 */
export const COMMISSIONERATE_MUMBAI_Z1 = 'Mumbai Customs Zone-I';

export type RegistryEventType =
  | 'suspension' | 'suspension_continuation' | 'suspension_revoked' | 'licence_revoked' | 'prohibition'
  | 'restoration' | 'activation' | 'validity_extension' | 'inoperative' | 'show_cause' | 'adjudication' | 'other';

export const EVENT_LABELS: Record<RegistryEventType, string> = {
  suspension: 'Suspension order',
  suspension_continuation: 'Suspension continuation order',
  suspension_revoked: 'Suspension revoked (lifted)',
  licence_revoked: 'Licence revocation',
  prohibition: 'Prohibition order',
  restoration: 'Licence restoration notice',
  activation: 'Licence activation notice',
  validity_extension: 'Licence validity extension notice',
  inoperative: 'Licence inoperative notice',
  show_cause: 'Show-cause notice (not a finding)',
  adjudication: 'Adjudication order (read the order for its outcome)',
  other: 'Other licence notice',
};
/** Events that, when they are the latest status-relevant event, mean the licence may not be usable. */
const ADVERSE: RegistryEventType[] = ['suspension', 'suspension_continuation', 'licence_revoked', 'prohibition', 'inoperative'];
/** Events that lift an earlier adverse event. Show-cause notices and "other" change nothing. */
const RESTORING: RegistryEventType[] = ['suspension_revoked', 'restoration', 'activation'];

export function classify(subject: string): RegistryEventType {
  const s = subject.toLowerCase();
  if (/show\s*cause|\bscn\b/.test(s)) return 'show_cause';
  if (/revocation of suspension|suspension revocation|revok\w* (the )?suspension|suspension\s+(is\s+)?revoked/.test(s)) return 'suspension_revoked';
  if (/continu\w* of suspension|suspension continu/.test(s)) return 'suspension_continuation';
  if (/suspen/.test(s)) return 'suspension';
  if (/prohibit/.test(s)) return 'prohibition';
  if (/revocation of (the )?(cb |customs broker )?licen|licen[cs]e\s+(is\s+|stands\s+)?revoked|licen[cs]e revocation/.test(s)) return 'licence_revoked';
  if (/inoperative/.test(s)) return 'inoperative';
  if (/restor/.test(s)) return 'restoration';
  if (/activat/.test(s)) return 'activation';
  if (/validity|life\s*time|extension|extended/.test(s)) return 'validity_extension';
  if (/order[- ]in[- ]original|adjudicat/.test(s)) return 'adjudication';
  return 'other';
}

/**
 * Licence numbers in titles appear as "(11/1708)", "CB No. 11/2232", "Licence No. 11/2248",
 * "License No. 11/2156". Notice numbers ("Order No. 11/2026-27") look similar, so a number is
 * taken only next to a licence keyword or alone in brackets, never when followed by a year suffix.
 */
export function extractLicences(subject: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /(?:\bCB\b|\bCHA\b|licen[cs]e|lic\.)\s*(?:no\.?|number)?\s*[:.-]?\s*(\d{1,3}\s*\/\s*\d{1,5})(?![\d/-])/gi,
    /\(\s*(?:CB\s*)?(\d{1,3}\s*\/\s*\d{1,5})\s*[),]/gi,
  ];
  for (const re of patterns) for (const m of subject.matchAll(re)) out.add(normaliseLicence(m[1]!));
  return [...out];
}

export function extractName(subject: string): string | null {
  const m = /M\s*\/\s*s\.?\s*([^()\[\]]+?)\s*(?:\(|,|\s-\s|\s-reg|\s+i\.?r\.?o\b|\s+in\s+(?:the|case|respect|mumbai)\b|\s+cb\s+(?:no|licen)|\s+licen|\s+for\b|\s*$)/i.exec(subject);
  if (!m) return null;
  const name = m[1]!
    .replace(/^M\s*\/\s*s\.?\s*/i, '')
    .replace(/\s*-\s*reg\.?$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.\s-]+$/, '')
    .trim();
  return name.length >= 3 && name.length <= 120 ? name : null;
}

/** PAN is not needed to identify a broker by licence number – mask it in stored titles. */
export const maskPan = (s: string) => s.replace(/\b([A-Z]{5})(\d{4})([A-Z])\b/g, '$1****$3');

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/�/g, '–');
const text = (h: string) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export interface NoticeRow {
  date: string | null;
  noticeNo: string | null;
  subject: string;
  url: string | null;
}

/** Parses the notice table used by mumbaicustomszone1.gov.in (Sr.No | DATE | Notice NO. | SUBJECT | Email). */
export function parseNoticeIndex(html: string, baseUrl: string): NoticeRow[] {
  const i = html.indexOf('<tbody>');
  if (i < 0) return [];
  const body = html.slice(i, html.indexOf('</tbody>', i));
  const rows: NoticeRow[] = [];
  for (const r of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...r[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]!);
    if (cells.length < 4) continue;
    const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text(cells[1]!));
    const href = /href="([^"]+\.pdf)"/i.exec(cells[3]!)?.[1];
    const subject = text(cells[3]!);
    if (!subject) continue;
    rows.push({
      date: d ? `${d[3]}-${d[2]}-${d[1]}` : null,
      noticeNo: text(cells[2]!) || null,
      subject,
      url: href ? new URL(href.replace(/^~/, ''), baseUrl).toString() : null,
    });
  }
  return rows;
}

export const OFFICIAL_INDEXES = [
  { url: 'https://mumbaicustomszone1.gov.in/notice/CBSuspendedProhibited', title: 'Mumbai Customs Zone-I – CB Suspended/Prohibited' },
  { url: 'https://mumbaicustomszone1.gov.in/notice/cbpublicnotice', title: 'Mumbai Customs Zone-I – CB Public Notices' },
] as const;

/** Import one fetched index page. The original HTML is stored with its checksum. */
export async function importNoticeIndex(input: { url: string; title: string; html: string; retrievedAt: Date; commissionerate?: string }) {
  const commissionerate = input.commissionerate ?? COMMISSIONERATE_MUMBAI_Z1;
  const hash = sha256(input.html);
  const rows = parseNoticeIndex(input.html, input.url);
  const key = `registry/${hash}.html`;
  await storage().put(key, Buffer.from(input.html, 'utf8'), 'text/html');
  return tx(async () => {
    const sourceId = newId('rsrc');
    let events = 0;
    let withoutLicence = 0;
    let brokers = 0;
    for (const r of rows) {
      const type = classify(r.subject);
      const licences = extractLicences(r.subject);
      const name = extractName(r.subject);
      const subject = maskPan(r.subject);
      const targets = licences.length ? licences : [null];
      if (!licences.length) withoutLicence++;
      for (const lic of targets) {
        let brokerId: string | null = null;
        if (lic) {
          const [existing] = await db().select().from(registryBrokers).where(and(eq(registryBrokers.licenceNorm, lic), eq(registryBrokers.commissionerate, commissionerate)));
          if (existing) {
            brokerId = existing.id;
            await db().update(registryBrokers).set({ lastImportedAt: input.retrievedAt, name: existing.name ?? name }).where(eq(registryBrokers.id, existing.id));
          } else {
            brokerId = newId('rbrk');
            await db().insert(registryBrokers).values({ id: brokerId, licenceRaw: lic, licenceNorm: lic, name, commissionerate, firstSourceId: sourceId, lastImportedAt: input.retrievedAt });
            brokers++;
          }
        }
        const ins = await db()
          .insert(registryEvents)
          .values({
            id: newId('rev'),
            brokerId,
            licenceNorm: lic,
            brokerNameRaw: name,
            eventType: type,
            eventDate: r.date,
            noticeNo: r.noticeNo,
            subject,
            documentUrl: r.url,
            indexSourceId: sourceId,
            commissionerate,
            reviewStatus: lic ? 'auto_extracted' : 'needs_review',
            extractionNote: lic ? 'Licence number and name read from the notice title' : 'No licence number in the notice title – open the notice PDF to identify the broker',
          })
          .onConflictDoNothing()
          .returning({ id: registryEvents.id });
        events += ins.length;
      }
    }
    await db().insert(registrySources).values({
      id: sourceId,
      kind: 'notice_index_page',
      url: input.url,
      title: input.title,
      commissionerate,
      publishedDate: rows.map((r) => r.date).filter(Boolean).sort().at(-1) ?? null,
      retrievedAt: input.retrievedAt,
      sha256: hash,
      storageKey: key,
      importStatus: rows.length === 0 ? 'failed' : withoutLicence ? 'partially_parsed' : 'parsed',
      notes: `${rows.length} notices read; ${rows.length - withoutLicence} with a licence number in the title; ${withoutLicence} need manual review`,
    });
    return { sourceId, rows: rows.length, newEvents: events, newBrokers: brokers, withoutLicence };
  });
}

/** Comparable form of a company name: lower case, no punctuation, no legal suffixes. */
export const nameKey = (n: string | null | undefined) =>
  (n ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(m s|pvt|private|ltd|limited|llp|india|the|co|company|and)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export type LookupOutcome = 'matched' | 'adverse' | 'no_match' | 'not_populated';

export async function registryStatus() {
  const sources = await db().select().from(registrySources).orderBy(desc(registrySources.retrievedAt));
  const latest = sources[0];
  const stale = !latest || Date.now() - latest.retrievedAt.getTime() > config.registryStaleDays * 86400_000;
  const [{ n } = { n: 0 }] = (await db().execute(`select count(*)::int as n from registry_brokers`) as unknown as { rows: { n: number }[] }).rows ?? [];
  return {
    populated: sources.length > 0,
    stale,
    latestRetrievedAt: latest?.retrievedAt ?? null,
    latestNoticeDate: sources.map((s) => s.publishedDate).filter(Boolean).sort().at(-1) ?? null,
    brokers: Number(n),
    sources: sources.slice(0, 10).map((s) => ({ title: s.title, url: s.url, retrievedAt: s.retrievedAt, publishedDate: s.publishedDate, importStatus: s.importStatus, notes: s.notes, commissionerate: s.commissionerate })),
  };
}

export async function lookupLicence(raw: string) {
  const status = await registryStatus();
  const licenceNorm = normaliseLicence(raw);
  if (!status.populated) {
    return { outcome: 'not_populated' as LookupOutcome, licenceNorm, stale: true, message: 'The broker registry has not been populated yet. No lookup is possible – confirm the broker with the relevant Customs authority.', status };
  }
  const brokers = await db().select().from(registryBrokers).where(eq(registryBrokers.licenceNorm, licenceNorm));
  if (!brokers.length) return { outcome: 'no_match' as LookupOutcome, licenceNorm, stale: status.stale, message: REGISTRY_NO_MATCH, staleMessage: status.stale ? REGISTRY_STALE : null, status };
  const events = await db().select().from(registryEvents).where(inArray(registryEvents.brokerId, brokers.map((b) => b.id)));
  events.sort((a, b) => (b.eventDate ?? '').localeCompare(a.eventDate ?? ''));
  const relevant = events.filter((e) => ADVERSE.includes(e.eventType as RegistryEventType) || RESTORING.includes(e.eventType as RegistryEventType));
  const latestRelevant = relevant[0];
  const adverse = !!latestRelevant && ADVERSE.includes(latestRelevant.eventType as RegistryEventType);
  // Notices whose title names the broker but gives no licence number cannot be linked by licence.
  // They are shown separately, clearly labelled as matched by name only.
  const keys = new Set(brokers.map((b) => nameKey(b.name)).filter((k) => k.length >= 4));
  const unlinked = keys.size ? await db().select().from(registryEvents).where(and(isNull(registryEvents.licenceNorm))) : [];
  const nameMatched = unlinked.filter((e) => keys.has(nameKey(e.brokerNameRaw)));
  nameMatched.sort((a, b) => (b.eventDate ?? '').localeCompare(a.eventDate ?? ''));
  const laterRestoringByName = adverse ? nameMatched.find((e) => RESTORING.includes(e.eventType as RegistryEventType) && (e.eventDate ?? '') >= (latestRelevant!.eventDate ?? '')) : undefined;
  const sources = await db().select().from(registrySources).where(inArray(registrySources.id, [...new Set([...events, ...nameMatched].map((e) => e.indexSourceId))]));
  const view = (e: typeof events[number], matchedBy: 'licence' | 'name') => ({
    type: e.eventType,
    label: EVENT_LABELS[e.eventType as RegistryEventType] ?? e.eventType,
    adverse: ADVERSE.includes(e.eventType as RegistryEventType),
    matchedBy,
    date: e.eventDate,
    noticeNo: e.noticeNo,
    subject: e.subject,
    documentUrl: e.documentUrl,
    commissionerate: e.commissionerate,
    reviewStatus: e.reviewStatus,
    snapshotRetrievedAt: sources.find((x) => x.id === e.indexSourceId)?.retrievedAt ?? null,
    sourceUrl: sources.find((x) => x.id === e.indexSourceId)?.url ?? null,
  });
  return {
    outcome: (adverse ? 'adverse' : 'matched') as LookupOutcome,
    licenceNorm,
    stale: status.stale,
    message: adverse
      ? `The most recent status-related notice found for this licence number is a ${EVENT_LABELS[latestRelevant!.eventType as RegistryEventType].toLowerCase()} dated ${latestRelevant!.eventDate ?? 'unknown'}.${laterRestoringByName ? ` A later notice dated ${laterRestoringByName.eventDate} (${EVENT_LABELS[laterRestoringByName.eventType as RegistryEventType].toLowerCase()}) names a broker with the same name but gives no licence number – read it to see whether it applies.` : ''} Check the source notices and confirm with the Customs authority before engaging this broker.`
      : `Registry record matched – snapshot dated ${status.latestRetrievedAt?.toISOString().slice(0, 10)}.`,
    disclaimer: REGISTRY_DISCLAIMER,
    staleMessage: status.stale ? REGISTRY_STALE : null,
    brokers: brokers.map((b) => ({ id: b.id, licence: b.licenceRaw, name: b.name, commissionerate: b.commissionerate, reviewStatus: b.reviewStatus })),
    events: events.map((e) => view(e, 'licence')),
    nameMatchedEvents: nameMatched.map((e) => view(e, 'name')),
    status,
  };
}
