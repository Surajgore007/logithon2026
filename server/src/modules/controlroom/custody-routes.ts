import type { Request, Router } from 'express';
import { custodyCancelSchema, custodyDecisionSchema, custodyInitiateSchema, custodyResolveSchema, custodyRespondSchema } from '@softlink/shared';
import { param, parse } from '../../lib/http';
import type { Principal } from './context';
import * as c from './custody';
import { shipmentTrust } from './trust';

type Exporter = Extract<Principal, { type: 'exporter' }>;
type Partner = Exclude<c.CustodyParty, Exporter>;

/** The same five custody actions for every party; who may do what is decided in the service, never here. */
function actionRoutes(r: Router, who: (req: Request) => c.CustodyParty) {
  r.post('/custody/:hid/decision', async (req, res) => res.json(await c.decideHandover(who(req), param(req, 'hid'), parse(custodyDecisionSchema, req.body))));
  r.post('/custody/:hid/respond', async (req, res) => res.json(await c.respondHandover(who(req), param(req, 'hid'), parse(custodyRespondSchema, req.body))));
  r.post('/custody/:hid/resolve', async (req, res) => res.json(await c.resolveHandover(who(req), param(req, 'hid'), parse(custodyResolveSchema, req.body))));
  r.post('/custody/:hid/cancel', async (req, res) => res.json(await c.cancelHandover(who(req), param(req, 'hid'), parse(custodyCancelSchema, req.body).reason)));
}

/** Exporter (/api/cr): handovers, trust & evidence view, and handovers the exporter itself sends (e.g. factory → transporter). */
export function mountExporterCustody(r: Router) {
  const E = (req: Request) => req.principal as Exporter;
  r.get('/shipments/:id/custody', async (req, res) => res.json(await c.listShipmentHandovers(E(req), param(req, 'id'))));
  r.post('/shipments/:id/custody', async (req, res) => res.status(201).json(await c.initiateHandover(E(req), param(req, 'id'), parse(custodyInitiateSchema, req.body))));
  r.get('/shipments/:id/trust', async (req, res) => res.json(await shipmentTrust(E(req), param(req, 'id'))));
  actionRoutes(r, E);
}

/** Partner workspaces (/api/transport, /api/warehouse, /api/forwarder): only the handovers the partner sends or receives. */
export function mountPartnerCustody(r: Router, who: (req: Request) => Partner) {
  r.get('/custody', async (req, res) => res.json(await c.listPartnerHandovers(who(req))));
  r.post('/custody', async (req, res) => res.status(201).json(await c.initiateHandover(who(req), who(req).shipmentId, parse(custodyInitiateSchema, req.body))));
  actionRoutes(r, who);
}
