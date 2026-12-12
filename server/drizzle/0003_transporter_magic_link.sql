CREATE TABLE "transport_sessions" (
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
ALTER TABLE "transport_invitations" ADD COLUMN "first_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transport_invitations" ADD COLUMN "otp_hash" text;--> statement-breakpoint
ALTER TABLE "transport_invitations" ADD COLUMN "otp_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transport_invitations" ADD COLUMN "otp_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transport_invitations" ADD COLUMN "otp_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transport_sessions" ADD CONSTRAINT "transport_sessions_invitation_id_transport_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."transport_invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_sessions" ADD CONSTRAINT "transport_sessions_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_sessions" ADD CONSTRAINT "transport_sessions_shipment_id_export_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."export_shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tsess_token_uq" ON "transport_sessions" USING btree ("token_hash");