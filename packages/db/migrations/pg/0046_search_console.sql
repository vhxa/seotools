CREATE TABLE "search_console_daily" (
	"domain_id" text NOT NULL,
	"day" text NOT NULL,
	"clicks" double precision NOT NULL,
	"impressions" double precision NOT NULL,
	"ctr" double precision NOT NULL,
	"position" double precision NOT NULL,
	CONSTRAINT "search_console_daily_domain_id_day_pk" PRIMARY KEY("domain_id","day")
);
--> statement-breakpoint
CREATE TABLE "search_console_inspections" (
	"domain_id" text NOT NULL,
	"url_hash" text NOT NULL,
	"base_hash" text NOT NULL,
	"url" text NOT NULL,
	"inspected_at" timestamp with time zone NOT NULL,
	"result" text NOT NULL,
	"refused_status" integer,
	CONSTRAINT "search_console_inspections_domain_id_url_hash_pk" PRIMARY KEY("domain_id","url_hash")
);
--> statement-breakpoint
CREATE TABLE "search_console_links" (
	"domain_id" text PRIMARY KEY NOT NULL,
	"property" text NOT NULL,
	"budget" integer DEFAULT 200 NOT NULL,
	"last_attempt" timestamp with time zone,
	"last_success" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	"outcome" text,
	"run_key" text,
	"progress" text,
	"inspection_day" text,
	"inspection_attempts" integer DEFAULT 0 NOT NULL,
	"quota_day" text,
	"refused_day" text,
	"refusal_streak" integer DEFAULT 0 NOT NULL,
	"last_inspected" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "search_console_pages" (
	"snapshot_id" text NOT NULL,
	"url_hash" text NOT NULL,
	"base_hash" text NOT NULL,
	"url" text NOT NULL,
	"clicks" double precision NOT NULL,
	"impressions" double precision NOT NULL,
	"ctr" double precision NOT NULL,
	"position" double precision NOT NULL,
	CONSTRAINT "search_console_pages_snapshot_id_url_hash_pk" PRIMARY KEY("snapshot_id","url_hash")
);
--> statement-breakpoint
CREATE TABLE "search_console_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"domain_id" text NOT NULL,
	"property" text NOT NULL,
	"final_day" text NOT NULL,
	"current_start" text NOT NULL,
	"previous_start" text NOT NULL,
	"previous_end" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone,
	"current_rows" integer DEFAULT 0 NOT NULL,
	"outside" integer DEFAULT 0 NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "search_console_daily" ADD CONSTRAINT "search_console_daily_domain_id_search_console_links_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."search_console_links"("domain_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_console_inspections" ADD CONSTRAINT "search_console_inspections_domain_id_search_console_links_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."search_console_links"("domain_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_console_links" ADD CONSTRAINT "search_console_links_domain_id_domains_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."domains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_console_pages" ADD CONSTRAINT "search_console_pages_snapshot_id_search_console_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."search_console_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_console_snapshots" ADD CONSTRAINT "search_console_snapshots_domain_id_search_console_links_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."search_console_links"("domain_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "search_console_inspections_base_idx" ON "search_console_inspections" USING btree ("domain_id","base_hash");--> statement-breakpoint
CREATE INDEX "search_console_pages_base_idx" ON "search_console_pages" USING btree ("snapshot_id","base_hash");--> statement-breakpoint
CREATE INDEX "search_console_pages_traffic_idx" ON "search_console_pages" USING btree ("snapshot_id","clicks" DESC NULLS LAST,"impressions" DESC NULLS LAST,"url_hash");--> statement-breakpoint
CREATE INDEX "search_console_snapshots_domain_idx" ON "search_console_snapshots" USING btree ("domain_id","fetched_at");