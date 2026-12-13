CREATE TABLE "custody_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"handover_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"actor_name" text NOT NULL,
	"on_behalf" boolean DEFAULT false NOT NULL,
	"action" text NOT NULL,
	"received_packages" integer,
	"remarks" text,
	"document_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"detail" jsonb,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custody_handovers" (
	"id" text PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"shipment_id" text NOT NULL,
	"from_type" text NOT NULL,
	"from_assignment_id" text,
	"from_name" text NOT NULL,
	"to_type" text NOT NULL,
	"to_assignment_id" text,
	"to_name" text NOT NULL,
	"to_org" text,
	"location" text,
	"handed_at" timestamp with time zone NOT NULL,
	"packages" integer,
	"package_type" text,
	"quantity" double precision,
	"quantity_unit" text,
	"vehicle_reg_no" text,
	"container_no" text,
	"seal_no" text,
	"condition" text,
	"remarks" text,
	"document_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"accuracy_m" integer,
	"location_source" text,
	"location_captured_at" timestamp with time zone,
	"state" text DEFAULT 'pending' NOT NULL,
	"discrepancy_status" text DEFAULT 'none' NOT NULL,
	"received_packages" integer,
	"received_quantity" double precision,
	"received_condition" text,
	"received_seal_no" text,
	"decision_remarks" text,
	"decided_by_type" text,
	"decided_by_name" text,
	"decided_on_behalf" boolean DEFAULT false NOT NULL,
	"decided_at" timestamp with time zone,
	"resolution_outcome" text,
	"resolution_remarks" text,
	"resolved_by_name" text,
	"resolved_at" timestamp with time zone,
	"legacy_table" text,
	"legacy_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "external_corroborations" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"subject_table" text NOT NULL,
	"subject_id" text NOT NULL,
	"external_event_id" text NOT NULL,
	"provider" text NOT NULL,
	"outcome" text NOT NULL,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification_checks" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"outcome" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text,
	"message" text NOT NULL,
	"detail" jsonb,
	"evaluated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD COLUMN "lat" double precision;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD COLUMN "lng" double precision;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD COLUMN "accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD COLUMN "location_source" text;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD COLUMN "location_captured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD COLUMN "lat" double precision;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD COLUMN "lng" double precision;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD COLUMN "accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD COLUMN "location_source" text;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD COLUMN "location_captured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD COLUMN "lat" double precision;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD COLUMN "lng" double precision;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD COLUMN "accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD COLUMN "location_source" text;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD COLUMN "location_captured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "custody_actions" ADD CONSTRAINT "custody_actions_handover_id_custody_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_actions" ADD CONSTRAINT "custody_actions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_corroborations" ADD CONSTRAINT "external_corroborations_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verification_checks" ADD CONSTRAINT "verification_checks_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cact_ho_idx" ON "custody_actions" USING btree ("handover_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cact_idem_uq" ON "custody_actions" USING btree ("handover_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "cho_ship_idx" ON "custody_handovers" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "cho_from_idx" ON "custody_handovers" USING btree ("from_assignment_id");--> statement-breakpoint
CREATE INDEX "cho_to_idx" ON "custody_handovers" USING btree ("to_assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cho_ref_uq" ON "custody_handovers" USING btree ("ref");--> statement-breakpoint
CREATE UNIQUE INDEX "cho_legacy_uq" ON "custody_handovers" USING btree ("legacy_table","legacy_id");--> statement-breakpoint
CREATE INDEX "xcor_ship_idx" ON "external_corroborations" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "xcor_uq" ON "external_corroborations" USING btree ("subject_table","subject_id","external_event_id");--> statement-breakpoint
CREATE INDEX "vchk_ship_idx" ON "verification_checks" USING btree ("shipment_id");--> statement-breakpoint
CREATE TRIGGER custody_actions_append_only BEFORE UPDATE OR DELETE ON "custody_actions" FOR EACH ROW EXECUTE FUNCTION append_only_table();
--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_state_chk" CHECK ("state" in ('pending','acknowledged','acknowledged_with_discrepancy','disputed','cancelled'));
--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_discrepancy_chk" CHECK ("discrepancy_status" in ('none','open','resolved'));
--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_decided_chk" CHECK ("state" in ('pending','cancelled') OR "decided_at" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "external_corroborations" ADD CONSTRAINT "xcor_outcome_chk" CHECK ("outcome" in ('consistent','conflicting'));
--> statement-breakpoint
-- Carry existing handover records into the common custody model. Legacy rows did not record who the receiver was on
-- CargoSync, so they are imported as handovers to an external receiver, decided by the exporter on its behalf.
INSERT INTO "custody_handovers" ("id","ref","shipment_id","from_type","from_assignment_id","from_name","to_type","to_name","to_org","location","handed_at","packages","condition","remarks","document_ids","state","discrepancy_status","decision_remarks","decided_by_type","decided_by_name","decided_on_behalf","decided_at","resolution_outcome","resolution_remarks","resolved_by_name","resolved_at","legacy_table","legacy_id","created_by_name","created_at","updated_at")
SELECT 'cho_' || h.id, 'HO-' || upper(substr(md5(h.id), 1, 10)), a.shipment_id, 'transporter', h.assignment_id, a.business_name, 'external', h.receiver_name, h.receiver_org, h.location, h.handed_at, h.packages, h.condition, h.remarks,
  CASE WHEN h.document_id IS NULL THEN '{}'::text[] ELSE ARRAY[h.document_id] END,
  CASE h.ack_status WHEN 'awaiting' THEN 'pending' WHEN 'acknowledged' THEN 'acknowledged' ELSE 'disputed' END,
  CASE h.ack_status WHEN 'disputed' THEN 'open' WHEN 'resolved' THEN 'resolved' ELSE 'none' END,
  CASE WHEN h.ack_status = 'resolved' THEN NULL ELSE h.ack_note END,
  CASE WHEN h.ack_status = 'awaiting' THEN NULL ELSE 'exporter' END, h.ack_by_name, h.ack_status <> 'awaiting',
  CASE WHEN h.ack_status = 'awaiting' THEN NULL ELSE coalesce(h.ack_at, h.created_at) END,
  CASE WHEN h.ack_status = 'resolved' THEN 'receipt_confirmed' END, CASE WHEN h.ack_status = 'resolved' THEN h.ack_note END,
  CASE WHEN h.ack_status = 'resolved' THEN h.ack_by_name END, CASE WHEN h.ack_status = 'resolved' THEN coalesce(h.ack_at, h.created_at) END,
  'transport_handovers', h.id, h.recorded_by_name, h.created_at, coalesce(h.ack_at, h.created_at)
FROM "transport_handovers" h JOIN "transport_assignments" a ON a.id = h.assignment_id;
--> statement-breakpoint
INSERT INTO "custody_handovers" ("id","ref","shipment_id","from_type","from_assignment_id","from_name","to_type","to_name","to_org","handed_at","packages","container_no","seal_no","condition","remarks","document_ids","state","discrepancy_status","decision_remarks","decided_by_type","decided_by_name","decided_on_behalf","decided_at","resolution_outcome","resolution_remarks","resolved_by_name","resolved_at","legacy_table","legacy_id","created_by_name","created_at","updated_at")
SELECT 'cho_' || h.id, 'HO-' || upper(substr(md5(h.id), 1, 10)), a.shipment_id, 'warehouse', h.assignment_id, a.facility_name, 'external', h.receiver_name, h.receiver_org, h.handed_at, h.packages, h.container_no, h.seal_no, h.condition, h.remarks,
  CASE WHEN h.document_id IS NULL THEN '{}'::text[] ELSE ARRAY[h.document_id] END,
  CASE h.ack_status WHEN 'awaiting' THEN 'pending' WHEN 'acknowledged' THEN 'acknowledged' ELSE 'disputed' END,
  CASE h.ack_status WHEN 'disputed' THEN 'open' WHEN 'resolved' THEN 'resolved' ELSE 'none' END,
  CASE WHEN h.ack_status = 'resolved' THEN NULL ELSE h.ack_note END,
  CASE WHEN h.ack_status = 'awaiting' THEN NULL ELSE 'exporter' END, h.ack_by_name, h.ack_status <> 'awaiting',
  CASE WHEN h.ack_status = 'awaiting' THEN NULL ELSE coalesce(h.ack_at, h.created_at) END,
  CASE WHEN h.ack_status = 'resolved' THEN 'receipt_confirmed' END, CASE WHEN h.ack_status = 'resolved' THEN h.ack_note END,
  CASE WHEN h.ack_status = 'resolved' THEN h.ack_by_name END, CASE WHEN h.ack_status = 'resolved' THEN coalesce(h.ack_at, h.created_at) END,
  'warehouse_handovers', h.id, h.recorded_by_name, h.created_at, coalesce(h.ack_at, h.created_at)
FROM "warehouse_handovers" h JOIN "warehouse_assignments" a ON a.id = h.assignment_id;
--> statement-breakpoint
INSERT INTO "custody_actions" ("id","handover_id","shipment_id","actor_type","actor_name","action","remarks","document_ids","detail","created_at")
SELECT 'cac_' || c.id, c.id, c.shipment_id, c.from_type, c.created_by_name, 'initiated', c.remarks, c.document_ids, '{"migrated":true}'::jsonb, c.created_at
FROM "custody_handovers" c WHERE c.legacy_table IS NOT NULL;
--> statement-breakpoint
INSERT INTO "custody_actions" ("id","handover_id","shipment_id","actor_type","actor_name","on_behalf","action","remarks","detail","created_at")
SELECT 'cad_' || c.id, c.id, c.shipment_id, 'exporter', coalesce(c.decided_by_name, 'Exporter'), true,
  CASE WHEN c.state = 'acknowledged' THEN 'accepted' ELSE 'disputed' END, coalesce(c.decision_remarks, c.resolution_remarks), '{"migrated":true}'::jsonb, c.decided_at
FROM "custody_handovers" c WHERE c.legacy_table IS NOT NULL AND c.decided_at IS NOT NULL;
--> statement-breakpoint
INSERT INTO "custody_actions" ("id","handover_id","shipment_id","actor_type","actor_name","action","remarks","detail","created_at")
SELECT 'car_' || c.id, c.id, c.shipment_id, 'exporter', c.resolved_by_name, 'resolved', c.resolution_remarks, '{"migrated":true,"outcome":"receipt_confirmed"}'::jsonb, c.resolved_at
FROM "custody_handovers" c WHERE c.legacy_table IS NOT NULL AND c.resolved_at IS NOT NULL;
