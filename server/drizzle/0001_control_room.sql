CREATE TABLE "broker_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"business_name" text NOT NULL,
	"licence_raw" text NOT NULL,
	"licence_norm" text NOT NULL,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"mobile" text,
	"station" text,
	"registry_outcome" text NOT NULL,
	"registry_broker_id" text,
	"registry_snapshot" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"revoke_reason" text
);
--> statement-breakpoint
CREATE TABLE "broker_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"assignment_id" text NOT NULL,
	"shipment_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"role" text DEFAULT 'customs_broker' NOT NULL,
	"permissions" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"delivery" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_opened_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"otp_hash" text,
	"otp_expires_at" timestamp with time zone,
	"otp_attempts" integer DEFAULT 0 NOT NULL,
	"otp_sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "broker_sessions" (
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
CREATE TABLE "cr_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"group_id" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"doc_type" text NOT NULL,
	"title" text NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"uploader_type" text NOT NULL,
	"uploader_id" text NOT NULL,
	"uploader_name" text NOT NULL,
	"shared_with_broker" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"status_note" text,
	"status_by" text,
	"status_at" timestamp with time zone,
	"superseded_by_id" text,
	"scan_status" text DEFAULT 'not_scanned' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customs_milestones" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"type" text NOT NULL,
	"status" text NOT NULL,
	"reference" text,
	"event_date" text,
	"remarks" text,
	"evidence_doc_id" text,
	"evidence_exception" text,
	"source" text,
	"updated_by_name" text,
	"updated_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customs_request_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"author_type" text NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"document_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customs_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"assignment_id" text NOT NULL,
	"kind" text NOT NULL,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"details" text NOT NULL,
	"required_action" text,
	"date_received" text,
	"response_deadline" text,
	"attachment_doc_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text
);
--> statement-breakpoint
CREATE TABLE "export_shipment_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"version" integer NOT NULL,
	"changes" jsonb NOT NULL,
	"actor_name" text NOT NULL,
	"actor_user_id" text,
	"broker_review_needed" boolean DEFAULT false NOT NULL,
	"broker_acknowledged_at" timestamp with time zone,
	"broker_acknowledged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "export_shipments" (
	"id" text PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"org_id" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"po_ref" text,
	"mode" text,
	"origin_country" text DEFAULT 'India' NOT NULL,
	"dest_country" text,
	"dispatch_place" text,
	"loading_port" text,
	"dest_port" text,
	"cargo_ready_date" text,
	"target_ship_date" text,
	"goods_description" text,
	"hs_code" text,
	"hs_needs_confirmation" boolean DEFAULT false NOT NULL,
	"quantity" double precision,
	"quantity_unit" text,
	"packages" integer,
	"package_type" text,
	"gross_weight_kg" double precision,
	"net_weight_kg" double precision,
	"dimensions" text,
	"volume_cbm" double precision,
	"currency" text,
	"value_minor" bigint,
	"invoice_no" text,
	"invoice_date" text,
	"goods_origin_country" text,
	"incoterm" text,
	"incoterm_place" text,
	"other_terms" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registry_brokers" (
	"id" text PRIMARY KEY NOT NULL,
	"licence_raw" text NOT NULL,
	"licence_norm" text NOT NULL,
	"name" text,
	"commissionerate" text NOT NULL,
	"first_source_id" text NOT NULL,
	"last_imported_at" timestamp with time zone NOT NULL,
	"review_status" text DEFAULT 'auto_extracted' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registry_events" (
	"id" text PRIMARY KEY NOT NULL,
	"broker_id" text,
	"licence_norm" text,
	"broker_name_raw" text,
	"event_type" text NOT NULL,
	"event_date" text,
	"notice_no" text,
	"subject" text NOT NULL,
	"document_url" text,
	"index_source_id" text NOT NULL,
	"commissionerate" text NOT NULL,
	"review_status" text DEFAULT 'auto_extracted' NOT NULL,
	"extraction_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "registry_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"commissionerate" text NOT NULL,
	"published_date" text,
	"retrieved_at" timestamp with time zone NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text,
	"import_status" text NOT NULL,
	"review_status" text DEFAULT 'not_reviewed' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipment_events" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"actor_name" text NOT NULL,
	"actor_role" text NOT NULL,
	"event_type" text NOT NULL,
	"summary" text NOT NULL,
	"prev_value" jsonb,
	"new_value" jsonb,
	"source" text NOT NULL,
	"document_id" text,
	"remarks" text,
	"exporter_action_required" boolean DEFAULT false NOT NULL,
	"broker_action_required" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "broker_assignments" ADD CONSTRAINT "broker_assignments_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_invitations" ADD CONSTRAINT "broker_invitations_assignment_id_broker_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."broker_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_invitations" ADD CONSTRAINT "broker_invitations_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_sessions" ADD CONSTRAINT "broker_sessions_invitation_id_broker_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."broker_invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_sessions" ADD CONSTRAINT "broker_sessions_assignment_id_broker_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."broker_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_sessions" ADD CONSTRAINT "broker_sessions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cr_documents" ADD CONSTRAINT "cr_documents_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customs_milestones" ADD CONSTRAINT "customs_milestones_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customs_request_messages" ADD CONSTRAINT "customs_request_messages_request_id_customs_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."customs_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customs_requests" ADD CONSTRAINT "customs_requests_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customs_requests" ADD CONSTRAINT "customs_requests_assignment_id_broker_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."broker_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_shipment_revisions" ADD CONSTRAINT "export_shipment_revisions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_shipments" ADD CONSTRAINT "export_shipments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bassign_shp_idx" ON "broker_assignments" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bassign_one_active_uq" ON "broker_assignments" USING btree ("shipment_id") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "binv_token_uq" ON "broker_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "binv_assign_idx" ON "broker_invitations" USING btree ("assignment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bsess_token_uq" ON "broker_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "crdoc_shp_idx" ON "cr_documents" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "crdoc_group_idx" ON "cr_documents" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cms_shp_type_uq" ON "customs_milestones" USING btree ("shipment_id","type");--> statement-breakpoint
CREATE INDEX "creqmsg_req_idx" ON "customs_request_messages" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "creq_shp_idx" ON "customs_requests" USING btree ("shipment_id","status");--> statement-breakpoint
CREATE INDEX "xrev_shp_idx" ON "export_shipment_revisions" USING btree ("shipment_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "xshp_ref_uq" ON "export_shipments" USING btree ("ref");--> statement-breakpoint
CREATE INDEX "xshp_org_idx" ON "export_shipments" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "regbrk_lic_uq" ON "registry_brokers" USING btree ("licence_norm","commissionerate");--> statement-breakpoint
CREATE INDEX "regev_lic_idx" ON "registry_events" USING btree ("licence_norm");--> statement-breakpoint
CREATE UNIQUE INDEX "regev_notice_uq" ON "registry_events" USING btree ("commissionerate","subject","event_date");--> statement-breakpoint
CREATE INDEX "regsrc_url_idx" ON "registry_sources" USING btree ("url");--> statement-breakpoint
CREATE INDEX "sev_shp_idx" ON "shipment_events" USING btree ("shipment_id","created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION shipment_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'shipment_events is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER shipment_events_no_update BEFORE UPDATE OR DELETE ON "shipment_events" FOR EACH ROW EXECUTE FUNCTION shipment_events_append_only();
