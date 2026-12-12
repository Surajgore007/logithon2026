ALTER TABLE "cr_documents" ADD COLUMN "shared_with_warehouse" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cr_documents" ADD COLUMN "warehouse_assignment_id" text;--> statement-breakpoint
CREATE TABLE "warehouse_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"exporter_org_id" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"facility_name" text NOT NULL,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text,
	"facility_address" text NOT NULL,
	"expected_arrival_date" text,
	"expected_packages" integer,
	"responsibility" text DEFAULT 'both' NOT NULL,
	"stuffing_location" text DEFAULT 'cfs' NOT NULL,
	"handling_instructions" text,
	"response_note" text,
	"responded_by_name" text,
	"responded_at" timestamp with time zone,
	"closed_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "warehouse_invitations" (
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
CREATE TABLE "warehouse_sessions" (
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
CREATE TABLE "warehouse_milestones" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"packages_confirmed" integer,
	"discrepancy_count" integer,
	"condition" text,
	"container_no" text,
	"seal_no" text,
	"remarks" text,
	"document_id" text,
	"idempotency_key" text,
	"source" text NOT NULL,
	"recorded_by_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "warehouse_handovers" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"receiver_name" text NOT NULL,
	"receiver_org" text,
	"handed_at" timestamp with time zone NOT NULL,
	"packages" integer,
	"condition" text,
	"container_no" text,
	"seal_no" text,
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
CREATE TABLE "warehouse_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"author_type" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "warehouse_assignments" ADD CONSTRAINT "warehouse_assignments_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_assignments" ADD CONSTRAINT "warehouse_assignments_exporter_org_id_organizations_id_fk" FOREIGN KEY ("exporter_org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_invitations" ADD CONSTRAINT "warehouse_invitations_assignment_id_warehouse_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."warehouse_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_invitations" ADD CONSTRAINT "warehouse_invitations_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_sessions" ADD CONSTRAINT "warehouse_sessions_invitation_id_warehouse_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."warehouse_invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_sessions" ADD CONSTRAINT "warehouse_sessions_assignment_id_warehouse_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."warehouse_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_sessions" ADD CONSTRAINT "warehouse_sessions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD CONSTRAINT "warehouse_milestones_assignment_id_warehouse_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."warehouse_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_milestones" ADD CONSTRAINT "warehouse_milestones_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_handovers" ADD CONSTRAINT "warehouse_handovers_assignment_id_warehouse_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."warehouse_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_messages" ADD CONSTRAINT "warehouse_messages_assignment_id_warehouse_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."warehouse_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wasg_shp_idx" ON "warehouse_assignments" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "wasg_org_idx" ON "warehouse_assignments" USING btree ("exporter_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "winv_token_uq" ON "warehouse_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "winv_asg_idx" ON "warehouse_invitations" USING btree ("assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wsess_token_uq" ON "warehouse_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "wms_asg_idx" ON "warehouse_milestones" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "whand_asg_idx" ON "warehouse_handovers" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "wmsg_asg_idx" ON "warehouse_messages" USING btree ("assignment_id");
