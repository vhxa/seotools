CREATE TABLE "backups" (
	"id" text PRIMARY KEY NOT NULL,
	"file_name" text,
	"size" bigint,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"trigger" text NOT NULL,
	"app_version" text NOT NULL,
	"migrations" integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX "backups_file_name_idx" ON "backups" USING btree ("file_name");--> statement-breakpoint
CREATE INDEX "backups_created_idx" ON "backups" USING btree ("status","created_at");