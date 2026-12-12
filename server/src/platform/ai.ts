import { z } from 'zod';
import { config } from '../config';
import { logger } from '../lib/logger';

/**
 * AI adapter. With GROQ_API_KEY (or ANTHROPIC_API_KEY) set, document field extraction and intent
 * parsing use the configured LLM with structured JSON outputs. Without a key – or on any error –
 * callers fall back to the rule-based engines in modules/intelligence. Every result says which mode
 * produced it, and extracted fields are only *suggestions* until a person confirms them.
 */
export const aiMode = (): 'groq' | 'claude' | 'rules' =>
  config.groqApiKey ? 'groq' : config.anthropicApiKey ? 'claude' : 'rules';

type Client = import('@anthropic-ai/sdk').default;
let clientP: Promise<Client> | null = null;
async function client(): Promise<Client> {
  clientP ??= import('@anthropic-ai/sdk').then((m) => new m.default({ apiKey: config.anthropicApiKey, timeout: 30_000, maxRetries: 1 }));
  return clientP;
}

async function groqStructured<S extends z.ZodType>(schema: S, system: string, user: string): Promise<z.infer<S> | null> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.groqApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.groqModel,
      temperature: 0,
      max_tokens: 2000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `${system}\nReturn ONLY a valid JSON object matching the requested schema.` },
        { role: 'user', content: user },
      ],
    }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`Groq API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) return null;
  const parsed = JSON.parse(raw) as unknown;
  const checked = schema.safeParse(parsed);
  return checked.success ? checked.data : null;
}

async function structured<S extends z.ZodType>(schema: S, system: string, user: string): Promise<z.infer<S> | null> {
  const mode = aiMode();
  if (mode === 'rules') return null;
  try {
    if (mode === 'groq') return await groqStructured(schema, system, user);
    const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
    const c = await client();
    const res = await c.messages.parse({
      model: config.aiModel,
      max_tokens: 4000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'low', format: zodOutputFormat(schema as never) },
    } as never);
    const r = res as unknown as { stop_reason: string; parsed_output: unknown };
    if (r.stop_reason === 'refusal' || r.parsed_output == null) return null;
    const checked = schema.safeParse(r.parsed_output);
    return checked.success ? checked.data : null;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : err }, 'AI call failed – using rule-based fallback');
    return null;
  }
}

export const ExtractedFieldsSchema = z.object({
  invoiceNo: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  invoiceValue: z.number().nullable(),
  currency: z.string().nullable(),
  grossWeightKg: z.number().nullable(),
  netWeightKg: z.number().nullable(),
  packages: z.number().nullable(),
  hsCode: z.string().nullable(),
  consignee: z.string().nullable(),
  containerNo: z.string().nullable(),
  blOrAwbNo: z.string().nullable(),
});
export type ExtractedFields = z.infer<typeof ExtractedFieldsSchema>;

export function aiExtractFields(docType: string, text: string) {
  return structured(
    ExtractedFieldsSchema,
    'You extract fields from Indian export shipping documents. Return JSON with exact keys: invoiceNo (string|null), invoiceDate (string|null), invoiceValue (number|null), currency (ISO string|null), grossWeightKg (number|null), netWeightKg (number|null), packages (number|null), hsCode (digits-only string|null), consignee (string|null), containerNo (string|null), blOrAwbNo (string|null). Return null for any field not clearly present.',
    `Document type: ${docType}\n\n<document>\n${text.slice(0, 60_000)}\n</document>`,
  );
}

export const IntentSchema = z.object({
  commodity: z.string().nullable(),
  cargoType: z.enum(['general', 'hazardous', 'reefer', 'perishable', 'pharma', 'oversized', 'high_value', 'textiles', 'engineering', 'agri']).nullable(),
  weightKg: z.number().nullable(),
  originCity: z.string().nullable(),
  destCity: z.string().nullable(),
  destCountry: z.string().nullable(),
  mode: z.enum(['sea_fcl', 'sea_lcl', 'air', 'road']).nullable(),
  urgent: z.boolean(),
});
export type AiIntent = z.infer<typeof IntentSchema>;

export function aiParseIntent(text: string) {
  return structured(
    IntentSchema,
    'You turn an Indian exporter\'s one-line shipment description into structured JSON with exact keys: commodity (string|null), cargoType ("general"|"hazardous"|"reefer"|"perishable"|"pharma"|"oversized"|"high_value"|"textiles"|"engineering"|"agri"|null), weightKg (number|null), originCity (Indian city|null), destCity (string|null), destCountry (English country name|null), mode ("sea_fcl"|"sea_lcl"|"air"|"road"|null), urgent (boolean). Choose sea_lcl for sea cargo under ~10 tonnes / 15 CBM unless a full container is mentioned.',
    text,
  );
}

export const ReadinessSummarySchema = z.object({
  status: z.enum(['ready_for_broker', 'needs_attention']),
  summary: z.string(),
  gaps: z.array(z.string()).max(5),
  nextStep: z.string(),
});
export type AiReadinessSummary = z.infer<typeof ReadinessSummarySchema>;

export function aiReadinessSummary(snapshot: Record<string, unknown>) {
  return structured(
    ReadinessSummarySchema,
    'You review an Indian export shipment draft/record before customs broker review. Never claim customs compliance or guarantee clearance. Return JSON with exact keys: status ("ready_for_broker"|"needs_attention"), summary (1-2 short plain sentences), gaps (array of up to 5 concrete missing items or risks), nextStep (1 concrete action for the exporter).',
    JSON.stringify(snapshot),
  );
}
