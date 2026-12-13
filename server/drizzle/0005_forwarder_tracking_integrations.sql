CREATE TABLE "external_events" (
	"id" text PRIMARY KEY NOT NULL,
	"subscription_id" text,
	"shipment_id" text NOT NULL,
	"provider" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"event_type" text NOT NULL,
	"description" text NOT NULL,
	"location" text,
	"occurred_at" timestamp with time zone,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"exporter_org_id" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"company_name" text NOT NULL,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text,
	"role" text NOT NULL,
	"scope" jsonb NOT NULL,
	"carrier_name" text,
	"booking_instructions" text,
	"response_note" text,
	"responded_by_name" text,
	"responded_at" timestamp with time zone,
	"closed_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"version" integer NOT NULL,
	"booking_ref" text NOT NULL,
	"carrier_name" text,
	"vessel_name" text,
	"voyage_no" text,
	"flight_no" text,
	"port_of_loading" text,
	"port_of_discharge" text,
	"etd" text,
	"eta" text,
	"cutoff_at" text,
	"container_info" text,
	"remarks" text,
	"change_reason" text,
	"recorded_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"delivery" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"first_opened_at" timestamp with time zone,
	"otp_hash" text,
	"otp_expires_at" timestamp with time zone,
	"otp_attempts" integer DEFAULT 0 NOT NULL,
	"otp_sent_at" timestamp with time zone,
	"first_accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"link_shared_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"author_type" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_milestones" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"location" text,
	"remarks" text,
	"document_id" text,
	"idempotency_key" text,
	"source" text NOT NULL,
	"recorded_by_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forwarder_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"invitation_id" text NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"ip" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"org_id" text NOT NULL,
	"provider" text NOT NULL,
	"reference_type" text NOT NULL,
	"reference" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracking_links" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"exporter_org_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"importer_name" text,
	"share" jsonb NOT NULL,
	"document_ids" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_viewed_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cr_documents" ADD COLUMN "shared_with_forwarder" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cr_documents" ADD COLUMN "forwarder_assignment_id" text;--> statement-breakpoint
ALTER TABLE "external_events" ADD CONSTRAINT "external_events_subscription_id_integration_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."integration_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_events" ADD CONSTRAINT "external_events_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_assignments" ADD CONSTRAINT "forwarder_assignments_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_bookings" ADD CONSTRAINT "forwarder_bookings_assignment_id_forwarder_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."forwarder_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_bookings" ADD CONSTRAINT "forwarder_bookings_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_invitations" ADD CONSTRAINT "forwarder_invitations_assignment_id_forwarder_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."forwarder_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_invitations" ADD CONSTRAINT "forwarder_invitations_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_messages" ADD CONSTRAINT "forwarder_messages_assignment_id_forwarder_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."forwarder_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD CONSTRAINT "forwarder_milestones_assignment_id_forwarder_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."forwarder_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_milestones" ADD CONSTRAINT "forwarder_milestones_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_sessions" ADD CONSTRAINT "forwarder_sessions_invitation_id_forwarder_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."forwarder_invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_sessions" ADD CONSTRAINT "forwarder_sessions_assignment_id_forwarder_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."forwarder_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forwarder_sessions" ADD CONSTRAINT "forwarder_sessions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_subscriptions" ADD CONSTRAINT "integration_subscriptions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_links" ADD CONSTRAINT "tracking_links_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "xev_dedupe_uq" ON "external_events" USING btree ("provider","dedupe_key");--> statement-breakpoint
CREATE INDEX "xev_ship_idx" ON "external_events" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "fasg_ship_idx" ON "forwarder_assignments" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fasg_one_active_uq" ON "forwarder_assignments" USING btree ("shipment_id") WHERE status in ('invited','awaiting_response','accepted');--> statement-breakpoint
CREATE UNIQUE INDEX "fbook_ver_uq" ON "forwarder_bookings" USING btree ("assignment_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "finv_token_uq" ON "forwarder_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "finv_asg_idx" ON "forwarder_invitations" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "fmsg_asg_idx" ON "forwarder_messages" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "fms_asg_idx" ON "forwarder_milestones" USING btree ("assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fms_idem_uq" ON "forwarder_milestones" USING btree ("assignment_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "fsess_token_uq" ON "forwarder_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "isub_uq" ON "integration_subscriptions" USING btree ("shipment_id","provider","reference_type","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "trk_token_uq" ON "tracking_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "trk_ship_idx" ON "tracking_links" USING btree ("shipment_id");--> statement-breakpoint
CREATE TRIGGER forwarder_milestones_append_only BEFORE UPDATE OR DELETE ON "forwarder_milestones" FOR EACH ROW EXECUTE FUNCTION append_only_table();
--> statement-breakpoint
CREATE TRIGGER forwarder_bookings_append_only BEFORE UPDATE OR DELETE ON "forwarder_bookings" FOR EACH ROW EXECUTE FUNCTION append_only_table();
--> statement-breakpoint
CREATE TRIGGER external_events_append_only BEFORE UPDATE OR DELETE ON "external_events" FOR EACH ROW EXECUTE FUNCTION append_only_table();
