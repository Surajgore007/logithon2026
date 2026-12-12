import type { PartyRole } from './vocab';

/**
 * Per-party permissions on a shipment. Stored on the party row so the exporter can grant or
 * revoke them; these are only the defaults. The server enforces them on every read.
 */
export interface PartyPermissions {
  /** See invoice value, commercial documents (invoice, PO, shipping bill, e-way bill, LC, insurance). */
  viewCommercials: boolean;
  /** Upload documents to the shipment. */
  uploadDocuments: boolean;
  /** Raise information requests / queries to the exporter. */
  raiseQueries: boolean;
}

export function defaultPartyPermissions(role: PartyRole): PartyPermissions {
  // The customs broker files the shipping bill from the invoice; the forwarder prepares
  // documents and insurance declarations; the insurer insures the invoice value.
  const commercial = role === 'exporter' || role === 'customs_broker' || role === 'freight_forwarder' || role === 'insurance';
  return { viewCommercials: commercial, uploadDocuments: true, raiseQueries: true };
}

/** Shipment profile fields that reveal prices; redacted for parties without viewCommercials. */
export const COMMERCIAL_FIELDS = ['invoiceValueMinor', 'invoiceCurrency', 'paymentTerms'] as const;

/** Profile fields that only the exporter (owner) may edit. */
export const EXPORTER_ONLY_FIELDS = [
  'title', 'buyerName', 'buyerAddress', 'buyerEmail', 'consigneeName', 'consigneeAddress', 'invoiceValueMinor',
  'invoiceCurrency', 'paymentTerms', 'incoterm', 'commodity', 'hsCode', 'cargoType', 'hazardous', 'unNumber',
] as const;

/** Fields a partner may update when they are the source of truth (e.g. the forwarder knows the vessel). */
export const PARTNER_EDITABLE_FIELDS: Partial<Record<PartyRole, readonly string[]>> = {
  freight_forwarder: ['etd', 'eta', 'vesselOrFlight', 'voyageNo', 'bookingNo', 'blNo', 'containerNos'],
  shipping_line: ['etd', 'eta', 'vesselOrFlight', 'voyageNo', 'blNo', 'containerNos'],
  transporter: ['containerNos', 'vehicleNo'],
  customs_broker: ['sbNo', 'sbDate', 'leoDate'],
};
