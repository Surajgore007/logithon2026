CREATE TABLE "transport_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"exporter_org_id" text NOT NULL,
	"transporter_org_id" text,
	"status" text DEFAULT 'invited' NOT NULL,
	"business_name" text NOT NULL,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text,
	"pickup_address" text NOT NULL,
	"delivery_location" text NOT NULL,
	"pickup_date" text,
	"pickup_window" text,
	"expected_delivery_date" text,
	"handling_instructions" text,
	"vehicle_requirements" text,
	"special_instructions" text,
	"response_deadline" text,
	"share_with_broker" boolean DEFAULT false NOT NULL,
	"response_note" text,
	"responded_by_name" text,
	"responded_at" timestamp with time zone,
	"closed_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_handovers" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"receiver_name" text NOT NULL,
	"receiver_org" text,
	"location" text NOT NULL,
	"handed_at" timestamp with time zone NOT NULL,
	"packages" integer,
	"condition" text,
	"remarks" text,
	"document_id" text,
	"recorded_by_name" text NOT NULL,
	"ack_status" text DEFAULT 'awaiting' NOT NULL,
	"ack_by_name" text,
	"ack_at" timestamp with time zone,
	"ack_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"delivery" text DEFAULT 'pending' NOT NULL,
	"redeemed_at" timestamp with time zone,
	"redeemed_by" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_issues" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"impact" text,
	"proposed_resolution" text,
	"document_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"reported_by_type" text NOT NULL,
	"reported_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"issue_id" text,
	"kind" text DEFAULT 'message' NOT NULL,
	"author_type" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_milestones" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"location" text,
	"remarks" text,
	"packages" integer,
	"condition" text,
	"document_id" text,
	"source" text NOT NULL,
	"corrects_id" text,
	"correction_reason" text,
	"recorded_by_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"pickup_date" text NOT NULL,
	"time_window" text NOT NULL,
	"address" text NOT NULL,
	"contact_name" text,
	"contact_phone" text,
	"instructions" text,
	"loading_duration" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"proposed_by_name" text NOT NULL,
	"response_note" text,
	"responded_by_name" text,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transport_vehicles" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"reg_no" text NOT NULL,
	"vehicle_type" text,
	"category" text NOT NULL,
	"capacity" text,
	"ownership" text NOT NULL,
	"driver_name" text NOT NULL,
	"driver_phone" text NOT NULL,
	"driver_licence" text,
	"planned_date" text,
	"planned_route" text,
	"change_reason" text,
	"replaced_at" timestamp with time zone,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transporter_fleet" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"category" text NOT NULL,
	"body_type" text,
	"capacity" text,
	"reg_no" text,
	"ownership" text NOT NULL,
	"availability" text DEFAULT 'available' NOT NULL,
	"region" text,
	"temperature_controlled" boolean DEFAULT false NOT NULL,
	"special_handling" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transporter_profiles" (
	"org_id" text PRIMARY KEY NOT NULL,
	"trading_name" text,
	"business_type" text,
	"pincode" text,
	"registration_details" text,
	"operating_regions" text,
	"services" text,
	"vehicle_categories" text,
	"cargo_categories" text,
	"operating_hours" text,
	"emergency_contact" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cr_documents" ADD COLUMN "shared_with_transporter" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cr_documents" ADD COLUMN "transport_assignment_id" text;--> statement-breakpoint
ALTER TABLE "shipment_events" ADD COLUMN "occurred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_exporter_org_id_organizations_id_fk" FOREIGN KEY ("exporter_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_transporter_org_id_organizations_id_fk" FOREIGN KEY ("transporter_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_handovers" ADD CONSTRAINT "transport_handovers_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_invitations" ADD CONSTRAINT "transport_invitations_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_issues" ADD CONSTRAINT "transport_issues_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_issues" ADD CONSTRAINT "transport_issues_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_messages" ADD CONSTRAINT "transport_messages_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD CONSTRAINT "transport_milestones_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_milestones" ADD CONSTRAINT "transport_milestones_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_schedules" ADD CONSTRAINT "transport_schedules_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_vehicles" ADD CONSTRAINT "transport_vehicles_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transporter_fleet" ADD CONSTRAINT "transporter_fleet_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transporter_profiles" ADD CONSTRAINT "transporter_profiles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasg_shp_idx" ON "transport_assignments" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "tasg_torg_idx" ON "transport_assignments" USING btree ("transporter_org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "tasg_one_active_uq" ON "transport_assignments" USING btree ("shipment_id") WHERE status in ('invited','awaiting_response','accepted');--> statement-breakpoint
CREATE INDEX "thand_asg_idx" ON "transport_handovers" USING btree ("assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tinv_hash_uq" ON "transport_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "tinv_asg_idx" ON "transport_invitations" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tiss_asg_idx" ON "transport_issues" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tmsg_asg_idx" ON "transport_messages" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tms_asg_idx" ON "transport_milestones" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tsch_asg_idx" ON "transport_schedules" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tveh_asg_idx" ON "transport_vehicles" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "tfleet_org_idx" ON "transporter_fleet" USING btree ("org_id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION append_only_table() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER transport_milestones_append_only BEFORE UPDATE OR DELETE ON "transport_milestones" FOR EACH ROW EXECUTE FUNCTION append_only_table();
