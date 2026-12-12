import { Router } from 'express';
import { z } from 'zod';
import { actorOf, requireAuth } from '../../lib/auth';
import { forbidden } from '../../lib/errors';
import { param, parse, q } from '../../lib/http';
import {
  addTeamMember,
  listOrgsForAdmin,
  listProviders,
  listTeam,
  orgWithProfile,
  providerDetail,
  requestVerification,
  setVerification,
  updateOrg,
} from './service';
import { matchProviders } from '../matching/engine';
import { CARGO_TYPES, CATEGORY_IDS, MODES, TRADE_LANES } from '../../../../shared/constants';

export const orgsRouter = Router();
orgsRouter.use(requireAuth);

const list = z.array(z.string().trim().min(1)).max(50);
const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  legal_name: z.string().trim().max(160).nullish(),
  gstin: z.string().trim().max(20).nullish(),
  iec: z.string().trim().max(20).nullish(),
  email: z.string().trim().email().nullish().or(z.literal('')),
  phone: z.string().trim().max(30).nullish(),
  website: z.string().trim().max(200).nullish(),
  address: z.string().trim().max(300).nullish(),
  city: z.string().trim().max(60).nullish(),
  state: z.string().trim().max(60).nullish(),
  description: z.string().trim().max(2000).nullish(),
  profile: z
    .object({
      categories: z.array(z.enum(CATEGORY_IDS as [string, ...string[]])).min(1).optional(),
      modes: list.optional(),
      trade_lanes: list.optional(),
      cargo_types: list.optional(),
      ports: list.optional(),
      service_states: list.optional(),
      certifications: list.optional(),
      years_in_business: z.number().int().min(0).max(200).nullish(),
      fleet_size: z.number().int().min(0).nullish(),
      warehouse_sqft: z.number().int().min(0).nullish(),
      price_index: z.number().min(0.5).max(2).optional(),
      avg_response_hours: z.number().min(0).max(240).optional(),
      api_enabled: z.boolean().optional(),
    })
    .optional(),
});

orgsRouter.get('/orgs/me', (req, res) => res.json(orgWithProfile(actorOf(req).orgId)));
orgsRouter.patch('/orgs/me', (req, res) => {
  const a = actorOf(req);
  res.json(updateOrg(a, a.orgId, parse(updateSchema, req.body)));
});
orgsRouter.post('/orgs/me/verification', (req, res) => res.json(requestVerification(actorOf(req))));
orgsRouter.get('/orgs/me/team', (req, res) => res.json(listTeam(actorOf(req))));
orgsRouter.post('/orgs/me/team', (req, res) => {
  const body = parse(
    z.object({
      name: z.string().trim().min(2),
      email: z.string().trim().email(),
      password: z.string().min(8),
      title: z.string().trim().optional(),
      phone: z.string().trim().optional(),
    }),
    req.body,
  );
  res.status(201).json(addTeamMember(actorOf(req), body));
});

// ----- directory -----
orgsRouter.get('/providers', (req, res) => {
  res.json(
    listProviders({
      q: q(req, 'q'),
      category: q(req, 'category'),
      city: q(req, 'city'),
      state: q(req, 'state'),
      lane: q(req, 'lane'),
      cargo: q(req, 'cargo'),
      mode: q(req, 'mode'),
      port: q(req, 'port'),
      verified: q(req, 'verified') === 'true',
      sort: q(req, 'sort') as 'rating' | 'name' | 'jobs' | 'response' | undefined,
    }),
  );
});
orgsRouter.get('/providers/:id', (req, res) => res.json(providerDetail(param(req, 'id'))));

// ----- smart matching -----
const matchSchema = z.object({
  category: z.enum(CATEGORY_IDS as [string, ...string[]]),
  mode: z.enum(MODES.map((m) => m.id) as [string, ...string[]]).nullish(),
  originCity: z.string().nullish(),
  originState: z.string().nullish(),
  originPort: z.string().nullish(),
  destinationCountry: z.string().nullish(),
  tradeLane: z.enum(TRADE_LANES.map((l) => l.id) as [string, ...string[]]).nullish(),
  cargoType: z.enum(CARGO_TYPES.map((c) => c.id) as [string, ...string[]]).nullish(),
  verifiedOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
orgsRouter.post('/match', (req, res) => {
  const a = actorOf(req);
  res.json(matchProviders({ ...parse(matchSchema, req.body), exporterOrgId: a.orgType === 'exporter' ? a.orgId : null }));
});

// ----- admin -----
orgsRouter.get('/admin/orgs', (req, res) => {
  if (!actorOf(req).isAdmin) throw forbidden();
  res.json(listOrgsForAdmin({ status: q(req, 'status'), type: q(req, 'type') }));
});
orgsRouter.post('/admin/orgs/:id/verification', (req, res) => {
  const body = parse(z.object({ status: z.enum(['verified', 'rejected', 'unverified']), note: z.string().optional() }), req.body);
  res.json(setVerification(actorOf(req), param(req, 'id'), body.status, body.note));
});
