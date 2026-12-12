import { z } from 'zod';
import { config } from '../config';
import { logger } from '../lib/logger';

/**
 * AI adapter. With ANTHROPIC_API_KEY set, document field extraction and intent parsing use
 * Claude with structured outputs. Without a key – or on any error/refusal – callers fall back
 * to the rule-based engines in modules/intelligence. Every result says which mode produced it,
 * and extracted fields are only *suggestions* until a person confirms them.
 */
export const aiMode = (): 'claude' | 'rules' => (config.anthropicApiKey ? 'claude' : 'rules');

type Client = import('@anthropic-ai/sdk').default;
let clientP: Promise<Client> | null = null;
async function client(): Promise<Client> {
  clientP ??= import('@anthropic-ai/sdk').then((m) => new m.default({ apiKey: config.anthropicApiKey, timeout: 30_000, maxRetries: 1 }));
  return clientP;
}

async function structured<S extends z.ZodType>(schema: S, system: string, user: string): Promise<z.infer<S> | null> {
  if (aiMode() !== 'claude') return null;
  try {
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
    'You extract fields from Indian export shipping documents. Return null for any field not clearly present. Weights in kilograms, HS code digits only, currency as ISO code.',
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
    'You turn an Indian exporter\'s one-line shipment description into structured fields. Origin is a city in India. Use English country names. Choose sea_lcl for sea cargo under ~10 tonnes / 15 CBM unless a full container is mentioned.',
    text,
  );
}
