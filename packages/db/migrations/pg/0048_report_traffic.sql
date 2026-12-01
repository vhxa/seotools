CREATE TABLE "search_console_issue_traffic" (
	"crawl_id" text PRIMARY KEY NOT NULL,
	"snapshot_id" text NOT NULL,
	"key" text NOT NULL,
	"summary" text NOT NULL,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "report_links" ADD COLUMN "issue_order" text DEFAULT 'importance' NOT NULL;--> statement-breakpoint
ALTER TABLE "search_console_issue_traffic" ADD CONSTRAINT "search_console_issue_traffic_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_console_issue_traffic" ADD CONSTRAINT "search_console_issue_traffic_snapshot_id_search_console_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."search_console_snapshots"("id") ON DELETE cascade ON UPDATE no action;