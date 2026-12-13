import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { config } from '../config';
import { closeDb, db, initDb, tx } from '../db/client';
import { crDocuments, exportShipments, forwarderAssignments, organizations, trackingLinks, transportAssignments, users, warehouseAssignments, brokerAssignments } from '../db/schema';
import { createTrackingLink } from '../modules/controlroom/tracking';
import * as svc from '../modules/controlroom/service';
import * as tr from '../modules/controlroom/transport';
import * as wh from '../modules/controlroom/warehouse';
import * as fw from '../modules/controlroom/forwarder';
import { storage } from '../platform/storage';
import { DEMO_EXPORTER_EMAIL, demoCounts, seedCargoSyncDemo } from '../seed/cargosync-demo';

/**
 * Demo environment commands (stop the API server first when using embedded PGlite – it holds the data folder):
 *   npm run demo:seed            create the demo tenant once (does nothing if it exists)
 *   npm run demo:links           issue fresh partner and importer links for the demo's open assignments
 *                                (normal flow: partners still confirm a one-time code sent by email / dev outbox)
 *   npm run demo:reset -- --yes  delete the demo tenant and everything attached to it (never in production)
 */
const cmd = process.argv[2] ?? 'seed';
if (!config.demoEnabled) {
  console.error('Demo mode is off on this server (DEMO_ENABLED=false). Nothing was changed.');
  process.exit(1);
}
await initDb();

async function demoTenant() {
  const [u] = await db().select().from(users).where(eq(users.email, DEMO_EXPORTER_EMAIL));
  if (!u) return null;
  const [o] = await db().select().from(organizations).where(eq(organizations.id, u.orgId));
  if (!o?.isDemo || !u.isDemo) throw new Error('The account with the demo email is not marked as demo – refusing to touch it.');
  return { user: u, org: o };
}

try {
  if (cmd === 'seed') {
    const r = await seedCargoSyncDemo();
    if (!r.created) console.log('Demo tenant already exists – nothing created.');
    else console.log(`Demo tenant created with ${r.shipments.length} shipments:\n${r.shipments.map((s) => `  ${s.ref}  ${s.outcome}`).join('\n')}`);
    console.log('Counts:', JSON.stringify(await demoCounts()));
    console.log(`Sign in as ${r.login.email} / ${r.login.password}`);
  } else if (cmd === 'links') {
    const t = await demoTenant();
    if (!t) throw new Error('No demo tenant – run npm run demo:seed first.');
    const ex = { type: 'exporter' as const, userId: t.user.id, orgId: t.org.id, name: t.user.name, orgName: t.org.name };
    const ships = await db().select().from(exportShipments).where(and(eq(exportShipments.orgId, t.org.id), eq(exportShipments.status, 'active')));
    for (const s of ships) {
      const out: string[] = [];
      const [ba] = await db().select().from(brokerAssignments).where(and(eq(brokerAssignments.shipmentId, s.id), eq(brokerAssignments.status, 'active')));
      if (ba) out.push(`broker       ${(await svc.issueInvitation(ex, ba.id)).link}`);
      const [ta] = await db().select().from(transportAssignments).where(and(eq(transportAssignments.shipmentId, s.id), inArray(transportAssignments.status, ['invited', 'awaiting_response', 'accepted'])));
      if (ta) out.push(`transporter  ${(await tr.reissueInvitation(ex, ta.id)).link}`);
      const [wa] = await db().select().from(warehouseAssignments).where(and(eq(warehouseAssignments.shipmentId, s.id), inArray(warehouseAssignments.status, ['invited', 'awaiting_response', 'accepted'])));
      if (wa) out.push(`warehouse    ${(await wh.reissueWarehouseInvitation(ex, wa.id)).inviteLink}`);
      const [fa] = await db().select().from(forwarderAssignments).where(and(eq(forwarderAssignments.shipmentId, s.id), inArray(forwarderAssignments.status, ['invited', 'awaiting_response', 'accepted'])));
      if (fa) out.push(`forwarder    ${(await fw.reissueForwarderInvitation(ex, fa.id)).inviteLink}`);
      const [tl] = await db().select().from(trackingLinks).where(and(eq(trackingLinks.shipmentId, s.id), isNull(trackingLinks.revokedAt)));
      if (tl) out.push(`importer     ${(await createTrackingLink(ex, s.id, { share: tl.share as never, documentIds: tl.documentIds ?? [], importerName: tl.importerName, expiresInDays: 60 })).trackingUrl}`);
      if (out.length) console.log(`\n${s.ref} – ${s.goodsDescription}\n  ${out.join('\n  ')}`);
    }
    console.log('\nPartners confirm a one-time code sent to their (example) email: find it in the dev outbox, or in the MAIL_OVERRIDE_TO inbox when email is configured.');
  } else if (cmd === 'reset') {
    if (config.isProd) throw new Error('demo:reset is not available in production.');
    if (!process.argv.includes('--yes')) throw new Error('This deletes the demo tenant and all of its records. Re-run with --yes to confirm.');
    const t = await demoTenant();
    if (!t) {
      console.log('No demo tenant – nothing to delete.');
    } else {
      const keys = (await db().select({ k: crDocuments.storageKey }).from(crDocuments).innerJoin(exportShipments, eq(exportShipments.id, crDocuments.shipmentId)).where(eq(exportShipments.orgId, t.org.id))).map((r) => r.k);
      await tx(async () => {
        // Shipment history is append-only (database triggers). Replica mode suspends triggers for this transaction only,
        // so the demo tenant – and nothing else – can be removed. Every delete below is scoped to the demo tenant's ids.
        await db().execute(sql`set local session_replication_role = replica`);
        const org = t.org.id;
        await db().execute(sql`create temp table demo_ids (id text primary key) on commit drop`);
        await db().execute(sql`insert into demo_ids select ${org} union select id from users where org_id = ${org} union select id from export_shipments where org_id = ${org} on conflict do nothing`);
        for (const table of ['broker_assignments', 'transport_assignments', 'warehouse_assignments', 'forwarder_assignments', 'customs_requests', 'tracking_links'])
          await db().execute(sql.raw(`insert into demo_ids select id from ${table} where shipment_id in (select id from demo_ids) on conflict do nothing`));
        for (const table of ['broker_invitations', 'transport_invitations', 'warehouse_invitations', 'forwarder_invitations'])
          await db().execute(sql.raw(`insert into demo_ids select id from ${table} where assignment_id in (select id from demo_ids) on conflict do nothing`));
        const cols = (await db().execute(sql`
          select table_name, column_name from information_schema.columns
           where table_schema = 'public' and column_name in ('id','org_id','exporter_org_id','user_id','shipment_id','assignment_id','invitation_id','request_id','actor_user_id','created_by','entity_id','actor_org_id')
        `)) as unknown as { rows: { table_name: string; column_name: string }[] };
        const rows = cols.rows ?? (cols as unknown as { table_name: string; column_name: string }[]);
        const byTable = new Map<string, string[]>();
        for (const r of rows) byTable.set(r.table_name, [...(byTable.get(r.table_name) ?? []), r.column_name]);
        let deleted = 0;
        for (const [table, cs] of byTable) {
          if (table === 'demo_ids') continue;
          const where = cs.map((c) => `"${c}" in (select id from demo_ids)`).join(' or ');
          const res = (await db().execute(sql.raw(`delete from "${table}" where ${where}`))) as unknown as { affectedRows?: number; rowCount?: number };
          deleted += Number(res.affectedRows ?? res.rowCount ?? 0);
        }
        console.log(`Deleted ${deleted} demo rows.`);
      });
      for (const k of keys) await storage().remove(k).catch(() => undefined);
      console.log(`Removed ${keys.length} demo files from storage.`);
    }
  } else {
    throw new Error(`Unknown command "${cmd}". Use seed, links or reset.`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await closeDb();
}
