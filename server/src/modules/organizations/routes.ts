import { Router } from 'express';
import { z } from 'zod';
import { kycSchema, matchCriteriaSchema, orgProfileSchema, partnerInviteSchema, teamInviteSchema } from '@softlink/shared';
import { actor, param, parse, q, qBool, qInt } from '../../lib/http';
import { matchProviders } from '../matching/engine';
import { requireOrgAdmin } from '../auth/middleware';
import * as orgs from './service';

export const orgsRouter = Router();

orgsRouter.get('/directory', async (req, res) => {
  res.json(
    await orgs.searchDirectory({
      q: q(req, 'q'), category: q(req, 'category'), mode: q(req, 'mode'), state: q(req, 'state'), port: q(req, 'port'),
      lane: q(req, 'lane'), cargo: q(req, 'cargo'), verified: qBool(req, 'verified'), available: qBool(req, 'available'),
      page: qInt(req, 'page', 1, 1000), pageSize: qInt(req, 'pageSize', 24, 100),
    }),
  );
});
orgsRouter.get('/directory/:id', async (req, res) => res.json(await orgs.providerProfile(param(req, 'id'))));
orgsRouter.post('/match', async (req, res) => res.json(await matchProviders(parse(matchCriteriaSchema, req.body), actor(req).orgId)));

orgsRouter.get('/orgs/me', async (req, res) => res.json(await orgs.myOrg(actor(req))));
orgsRouter.patch('/orgs/me', requireOrgAdmin, async (req, res) => res.json(await orgs.updateMyOrg(actor(req), parse(orgProfileSchema, req.body))));
orgsRouter.put('/orgs/me/kyc', requireOrgAdmin, async (req, res) => res.json(await orgs.submitKyc(actor(req), parse(kycSchema, req.body))));
orgsRouter.get('/orgs/me/team', async (req, res) => res.json(await orgs.team(actor(req))));
orgsRouter.post('/orgs/me/team', requireOrgAdmin, async (req, res) => res.status(201).json(await orgs.inviteMember(actor(req), parse(teamInviteSchema, req.body))));
orgsRouter.patch('/orgs/me/team/:userId', requireOrgAdmin, async (req, res) => {
  const body = parse(z.object({ role: z.enum(['admin', 'staff', 'viewer']).optional(), status: z.enum(['active', 'disabled']).optional() }), req.body);
  res.json(await orgs.updateMember(actor(req), param(req, 'userId'), body));
});
orgsRouter.get('/partners', async (req, res) => res.json(await orgs.myPartners(actor(req))));
orgsRouter.post('/partners/invite', async (req, res) => res.status(201).json(await orgs.invitePartner(actor(req), parse(partnerInviteSchema, req.body))));
